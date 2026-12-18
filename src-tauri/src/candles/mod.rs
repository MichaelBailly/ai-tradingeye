mod archive;
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::params;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{
    Candle, CandlesResponse, Timeframe, get_utc_month_start_seconds, get_utc_week_start_seconds,
    now_millis, parse_instrument_id,
};
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::provider_settings::{AlpacaRuntimeConfig, ProviderSettingsService};
use crate::providers::alpaca::{AlpacaMarketClient, is_alpaca_instrument};
use crate::providers::kraken::KrakenMarketClient;

pub const DEFAULT_CACHE_TTL_MS: i64 = 30_000;

#[derive(Debug, Clone)]
struct SyncMetadata {
    synced_at_ms: i64,
    forming_candles: Vec<Candle>,
    config_generation: u64,
}

pub type LiveChannelInvalidationFuture = Pin<Box<dyn Future<Output = Result<(), IpcError>> + Send>>;

pub type LiveChannelInvalidationHook =
    Arc<dyn Fn(String, Timeframe, u64) -> LiveChannelInvalidationFuture + Send + Sync>;

#[derive(Clone)]
pub struct CandleService {
    archive_source_url: String,
    archive: Arc<archive::ArchiveJobs>,
    db: DatabaseWorker,
    kraken: Arc<dyn KrakenMarketClient>,
    alpaca: Option<Arc<dyn AlpacaMarketClient>>,
    provider_settings: Option<ProviderSettingsService>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    cache_ttl_ms: i64,
    sync_by_key: Arc<Mutex<HashMap<String, SyncMetadata>>>,
    live_invalidation_hooks: Arc<Mutex<Vec<LiveChannelInvalidationHook>>>,
    next_invalidation_gen: Arc<AtomicU64>,
}

impl std::fmt::Debug for CandleService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CandleService")
            .field("cache_ttl_ms", &self.cache_ttl_ms)
            .finish_non_exhaustive()
    }
}

impl CandleService {
    #[cfg(any(test, feature = "e2e"))]
    pub fn with_archive_source(mut self, url: String) -> Self {
        self.archive_source_url = url;
        self
    }
    pub fn new(db: DatabaseWorker, kraken: Arc<dyn KrakenMarketClient>) -> Self {
        Self::with_options(db, kraken, Arc::new(now_millis), DEFAULT_CACHE_TTL_MS)
    }

    pub fn with_options(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
        cache_ttl_ms: i64,
    ) -> Self {
        Self {
            archive_source_url: crate::providers::kraken_archive::DISCOVERY_URL.into(),
            archive: Arc::new(archive::ArchiveJobs::default()),
            db,
            kraken,
            alpaca: None,
            provider_settings: None,
            now,
            cache_ttl_ms,
            sync_by_key: Arc::new(Mutex::new(HashMap::new())),
            live_invalidation_hooks: Arc::new(Mutex::new(Vec::new())),
            next_invalidation_gen: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn with_providers(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        alpaca: Arc<dyn AlpacaMarketClient>,
        provider_settings: ProviderSettingsService,
    ) -> Self {
        Self::with_providers_and_options(
            db,
            kraken,
            alpaca,
            provider_settings,
            Arc::new(now_millis),
            DEFAULT_CACHE_TTL_MS,
        )
    }

    pub fn with_providers_and_options(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        alpaca: Arc<dyn AlpacaMarketClient>,
        provider_settings: ProviderSettingsService,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
        cache_ttl_ms: i64,
    ) -> Self {
        Self {
            archive_source_url: crate::providers::kraken_archive::DISCOVERY_URL.into(),
            archive: Arc::new(archive::ArchiveJobs::default()),
            db,
            kraken,
            alpaca: Some(alpaca),
            provider_settings: Some(provider_settings),
            now,
            cache_ttl_ms,
            sync_by_key: Arc::new(Mutex::new(HashMap::new())),
            live_invalidation_hooks: Arc::new(Mutex::new(Vec::new())),
            next_invalidation_gen: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn register_live_invalidation_hook(&self, hook: LiveChannelInvalidationHook) {
        let mut guard = self
            .live_invalidation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.push(hook);
    }

    async fn notify_live_channel_invalidated(
        &self,
        instrument: &str,
        timeframe: Timeframe,
    ) -> Result<(), IpcError> {
        let invalidation_gen = self.next_invalidation_gen.fetch_add(1, Ordering::AcqRel) + 1;
        let hooks = self
            .live_invalidation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        for hook in hooks {
            hook(instrument.to_string(), timeframe, invalidation_gen).await?;
        }
        Ok(())
    }

    /// Clears in-memory sync metadata for non-Kraken (Alpaca) instruments after a feed change.
    pub fn invalidate_alpaca_sync_state(&self) {
        let mut guard = self
            .sync_by_key
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|key, _| key.starts_with("KRAKEN:"));
    }

    async fn read_cached_candles(
        &self,
        instrument: &str,
        timeframe: Timeframe,
    ) -> Result<Vec<Candle>, PersistenceError> {
        let instrument = instrument.to_string();
        let tf_str = timeframe.as_str().to_string();
        self.db
            .execute(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT open_time, open, high, low, close, volume, is_closed
                         FROM candles
                         WHERE instrument = ?1 AND timeframe = ?2
                         ORDER BY open_time ASC",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let rows = stmt
                    .query_map(params![instrument, tf_str], |row| {
                        let is_closed_int: i64 = row.get(6)?;
                        Ok(Candle {
                            open_time: row.get(0)?,
                            open: row.get(1)?,
                            high: row.get(2)?,
                            low: row.get(3)?,
                            close: row.get(4)?,
                            volume: row.get(5)?,
                            is_closed: is_closed_int != 0,
                        })
                    })
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let mut candles = Vec::new();
                for row in rows {
                    candles.push(row.map_err(|_| PersistenceError::QueryFailed)?);
                }
                Ok(candles)
            })
            .await
    }

    async fn persist_closed_candles(
        &self,
        instrument: &str,
        timeframe: Timeframe,
        closed_candles: Vec<Candle>,
    ) -> Result<(), PersistenceError> {
        if closed_candles.is_empty() {
            return Ok(());
        }

        let instrument = instrument.to_string();
        let tf_str = timeframe.as_str().to_string();
        self.db
            .transaction(move |tx| {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume, is_closed)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)
                         ON CONFLICT(instrument, timeframe, open_time) DO UPDATE SET
                             open = excluded.open,
                             high = excluded.high,
                             low = excluded.low,
                             close = excluded.close,
                             volume = excluded.volume,
                             is_closed = excluded.is_closed",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                for candle in closed_candles {
                    stmt.execute(params![
                        instrument,
                        tf_str,
                        candle.open_time,
                        candle.open,
                        candle.high,
                        candle.low,
                        candle.close,
                        candle.volume
                    ])
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                Ok(())
            })
            .await
    }

    async fn persist_closed_candles_fenced(
        &self,
        instrument: &str,
        timeframe: Timeframe,
        closed_candles: Vec<Candle>,
        provider_settings: &ProviderSettingsService,
        expected_generation: u64,
    ) -> Result<bool, PersistenceError> {
        if closed_candles.is_empty() {
            return Ok(provider_settings.current_generation() == expected_generation);
        }

        let instrument = instrument.to_string();
        let tf_str = timeframe.as_str().to_string();
        let settings = provider_settings.clone();
        self.db
            .transaction(move |tx| {
                if settings.current_generation() != expected_generation {
                    return Ok(false);
                }

                let mut stmt = tx
                    .prepare(
                        "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume, is_closed)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)
                         ON CONFLICT(instrument, timeframe, open_time) DO UPDATE SET
                             open = excluded.open,
                             high = excluded.high,
                             low = excluded.low,
                             close = excluded.close,
                             volume = excluded.volume,
                             is_closed = excluded.is_closed",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                for candle in closed_candles {
                    stmt.execute(params![
                        instrument,
                        tf_str,
                        candle.open_time,
                        candle.open,
                        candle.high,
                        candle.low,
                        candle.close,
                        candle.volume
                    ])
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                Ok(true)
            })
            .await
    }

    async fn replace_cached_candles_transactional_fenced(
        &self,
        instrument: &str,
        timeframe: Timeframe,
        closed_candles: Vec<Candle>,
        provider_settings: &ProviderSettingsService,
        expected_generation: u64,
    ) -> Result<bool, PersistenceError> {
        let instrument = instrument.to_string();
        let tf_str = timeframe.as_str().to_string();
        let settings = provider_settings.clone();
        self.db
            .transaction(move |tx| {
                if settings.current_generation() != expected_generation {
                    return Ok(false);
                }

                tx.execute(
                    "DELETE FROM candles WHERE instrument = ?1 AND timeframe = ?2",
                    params![instrument, tf_str],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;

                if !closed_candles.is_empty() {
                    let mut stmt = tx
                        .prepare(
                            "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume, is_closed)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)",
                        )
                        .map_err(|_| PersistenceError::QueryFailed)?;

                    for candle in closed_candles {
                        stmt.execute(params![
                            instrument,
                            tf_str,
                            candle.open_time,
                            candle.open,
                            candle.high,
                            candle.low,
                            candle.close,
                            candle.volume
                        ])
                        .map_err(|_| PersistenceError::QueryFailed)?;
                    }
                }

                Ok(true)
            })
            .await
    }

    fn is_material_close_revision(cached_close: f64, fetched_close: f64) -> bool {
        let tolerance = 1e-6_f64.max(cached_close.abs() * 1e-6);
        (fetched_close - cached_close).abs() > tolerance
    }

    async fn load_native_kraken_candles(
        &self,
        instrument: &str,
        symbol: &str,
        timeframe: Timeframe,
    ) -> Result<CandlesResponse, IpcError> {
        let cached = self.read_cached_candles(instrument, timeframe).await?;
        let latest_cached_open_time = cached.last().map(|c| c.open_time);

        let now_ms = (self.now)();
        let now_seconds = now_ms.div_euclid(1_000);
        let step_seconds = timeframe.step_seconds();
        let current_bucket_start = match timeframe {
            Timeframe::M1 => get_utc_month_start_seconds(now_seconds),
            Timeframe::W1 => get_utc_week_start_seconds(now_seconds),
            _ => now_seconds.div_euclid(step_seconds) * step_seconds,
        };

        let cache_key = format!("{instrument}:{}", timeframe.as_str());
        let last_sync = {
            let guard = self
                .sync_by_key
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.get(&cache_key).cloned()
        };

        let has_up_to_date_closed_history = latest_cached_open_time
            .is_some_and(|latest| latest + step_seconds >= current_bucket_start);
        let is_within_ttl = last_sync
            .as_ref()
            .is_some_and(|meta| now_ms.saturating_sub(meta.synced_at_ms) < self.cache_ttl_ms);

        if has_up_to_date_closed_history
            && is_within_ttl
            && let Some(meta) = last_sync
        {
            let mut merged = BTreeMap::new();
            for candle in cached {
                merged.insert(candle.open_time, candle);
            }
            for candle in meta.forming_candles {
                if candle.open_time >= current_bucket_start {
                    merged.insert(candle.open_time, candle);
                }
            }
            return Ok(CandlesResponse {
                instrument: instrument.to_string(),
                timeframe,
                candles: merged.into_values().collect(),
                stale: false,
                error: None,
            });
        }

        match self
            .kraken
            .fetch_ohlc(symbol.to_string(), timeframe, latest_cached_open_time)
            .await
        {
            Ok(fetched) => {
                let mut closed_fetched = Vec::new();
                let mut forming_candles = Vec::new();
                for candle in fetched.candles {
                    if candle.is_closed {
                        closed_fetched.push(candle);
                    } else {
                        forming_candles.push(candle);
                    }
                }

                self.persist_closed_candles(instrument, timeframe, closed_fetched.clone())
                    .await?;

                {
                    let mut guard = self
                        .sync_by_key
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    guard.insert(
                        cache_key,
                        SyncMetadata {
                            synced_at_ms: (self.now)(),
                            forming_candles: forming_candles.clone(),
                            config_generation: 0,
                        },
                    );
                }

                let mut merged = BTreeMap::new();
                for candle in cached {
                    merged.insert(candle.open_time, candle);
                }
                for candle in closed_fetched {
                    merged.insert(candle.open_time, candle);
                }
                for candle in forming_candles {
                    merged.insert(candle.open_time, candle);
                }

                Ok(CandlesResponse {
                    instrument: instrument.to_string(),
                    timeframe,
                    candles: merged.into_values().collect(),
                    stale: false,
                    error: None,
                })
            }
            Err(err) => {
                if !cached.is_empty() {
                    Ok(CandlesResponse {
                        instrument: instrument.to_string(),
                        timeframe,
                        candles: cached,
                        stale: true,
                        error: Some(err.message),
                    })
                } else {
                    Err(IpcError::from(err))
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn load_native_alpaca_candles(
        &self,
        instrument: &str,
        symbol: &str,
        timeframe: Timeframe,
        config: &AlpacaRuntimeConfig,
        config_generation: u64,
        provider_settings: &ProviderSettingsService,
        alpaca: &Arc<dyn AlpacaMarketClient>,
    ) -> Result<CandlesResponse, IpcError> {
        let cached = self.read_cached_candles(instrument, timeframe).await?;
        let latest_cached = cached.last().cloned();
        let latest_cached_open_time = latest_cached.as_ref().map(|c| c.open_time);

        let now_ms = (self.now)();
        let now_seconds = now_ms.div_euclid(1_000);
        let step_seconds = timeframe.step_seconds();
        let current_bucket_start = match timeframe {
            Timeframe::M1 => get_utc_month_start_seconds(now_seconds),
            Timeframe::W1 => get_utc_week_start_seconds(now_seconds),
            _ => now_seconds.div_euclid(step_seconds) * step_seconds,
        };

        let cache_key = format!("{instrument}:{}", timeframe.as_str());
        let last_sync = {
            let guard = self
                .sync_by_key
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.get(&cache_key).cloned()
        };

        let has_up_to_date_closed_history = latest_cached_open_time
            .is_some_and(|latest| latest + step_seconds >= current_bucket_start);
        let is_within_ttl = last_sync.as_ref().is_some_and(|meta| {
            meta.config_generation == config_generation
                && now_ms.saturating_sub(meta.synced_at_ms) < self.cache_ttl_ms
        });

        if has_up_to_date_closed_history
            && is_within_ttl
            && let Some(meta) = last_sync
        {
            let mut merged = BTreeMap::new();
            for candle in cached {
                merged.insert(candle.open_time, candle);
            }
            for candle in meta.forming_candles {
                if candle.open_time >= current_bucket_start {
                    merged.insert(candle.open_time, candle);
                }
            }
            return Ok(CandlesResponse {
                instrument: instrument.to_string(),
                timeframe,
                candles: merged.into_values().collect(),
                stale: false,
                error: None,
            });
        }

        let fetch_result = alpaca
            .fetch_bars(
                config,
                symbol.to_string(),
                timeframe,
                latest_cached_open_time,
            )
            .await;

        let initial_fetched = match fetch_result {
            Ok(bars) => bars,
            Err(err) => {
                if !cached.is_empty() && provider_settings.current_generation() == config_generation
                {
                    return Ok(CandlesResponse {
                        instrument: instrument.to_string(),
                        timeframe,
                        candles: cached,
                        stale: true,
                        error: Some(err.to_string()),
                    });
                }
                return Err(IpcError::from(err));
            }
        };

        let mut needs_full_replacement = false;
        let mut active_fetched = initial_fetched;

        if let Some(ref latest) = latest_cached
            && let Some(overlapped) = active_fetched
                .iter()
                .find(|c| c.open_time == latest.open_time)
            && Self::is_material_close_revision(latest.close, overlapped.close)
        {
            match alpaca
                .fetch_bars(config, symbol.to_string(), timeframe, None)
                .await
            {
                Ok(full_bars) => {
                    needs_full_replacement = true;
                    active_fetched = full_bars;
                }
                Err(err) => {
                    // Failed replacement preserves prior cached data and serves stale fallback.
                    if provider_settings.current_generation() == config_generation {
                        return Ok(CandlesResponse {
                            instrument: instrument.to_string(),
                            timeframe,
                            candles: cached,
                            stale: true,
                            error: Some(err.to_string()),
                        });
                    }
                    return Err(IpcError::from(err));
                }
            }
        }

        // Generation check: an obsolete pre-change fetch must never overwrite SQLite or sync state.
        if provider_settings.current_generation() != config_generation {
            return Err(IpcError::new(
                IpcErrorCode::ProviderFailure,
                "Provider configuration changed while loading historical candles. Please retry.",
            ));
        }

        let mut closed_fetched = Vec::new();
        let mut forming_candles = Vec::new();
        for candle in active_fetched {
            if candle.is_closed {
                closed_fetched.push(candle);
            } else {
                forming_candles.push(candle);
            }
        }

        let mut invalidation_error: Option<String> = None;
        if needs_full_replacement {
            let committed = self
                .replace_cached_candles_transactional_fenced(
                    instrument,
                    timeframe,
                    closed_fetched.clone(),
                    provider_settings,
                    config_generation,
                )
                .await?;
            if !committed {
                return Err(IpcError::new(
                    IpcErrorCode::ProviderFailure,
                    "Provider configuration changed while loading historical candles. Please retry.",
                ));
            }
            if let Err(err) = self
                .notify_live_channel_invalidated(instrument, timeframe)
                .await
            {
                invalidation_error = Some(err.message);
            }
        } else {
            let committed = self
                .persist_closed_candles_fenced(
                    instrument,
                    timeframe,
                    closed_fetched.clone(),
                    provider_settings,
                    config_generation,
                )
                .await?;
            if !committed {
                return Err(IpcError::new(
                    IpcErrorCode::ProviderFailure,
                    "Provider configuration changed while loading historical candles. Please retry.",
                ));
            }
        }

        if invalidation_error.is_none() {
            let mut guard = self
                .sync_by_key
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if provider_settings.current_generation() == config_generation {
                guard.insert(
                    cache_key,
                    SyncMetadata {
                        synced_at_ms: (self.now)(),
                        forming_candles: forming_candles.clone(),
                        config_generation,
                    },
                );
            }
        }

        let mut merged = BTreeMap::new();
        if !needs_full_replacement {
            for candle in cached {
                merged.insert(candle.open_time, candle);
            }
        }
        for candle in closed_fetched {
            merged.insert(candle.open_time, candle);
        }
        for candle in forming_candles {
            merged.insert(candle.open_time, candle);
        }

        Ok(CandlesResponse {
            instrument: instrument.to_string(),
            timeframe,
            candles: merged.into_values().collect(),
            stale: invalidation_error.is_some(),
            error: invalidation_error,
        })
    }

    pub async fn load_candles(
        &self,
        raw_instrument: &str,
        raw_timeframe: &str,
    ) -> Result<CandlesResponse, IpcError> {
        let parsed = parse_instrument_id(raw_instrument).ok_or_else(|| {
            IpcError::new(
                IpcErrorCode::InvalidInput,
                format!("Invalid instrument \"{raw_instrument}\"."),
            )
        })?;

        let timeframe = Timeframe::parse(raw_timeframe).ok_or_else(|| {
            IpcError::new(
                IpcErrorCode::InvalidInput,
                format!("Invalid timeframe \"{raw_timeframe}\"."),
            )
        })?;

        if parsed.exchange == "KRAKEN" {
            if matches!(timeframe, Timeframe::W1 | Timeframe::M1) {
                let daily = self
                    .load_native_kraken_candles(&parsed.id, &parsed.symbol, Timeframe::D1)
                    .await?;
                return Ok(CandlesResponse {
                    instrument: daily.instrument,
                    timeframe,
                    candles: archive::aggregate(
                        &daily.candles,
                        &archive::coverage(&self.db, &parsed.id)
                            .await
                            .map_err(IpcError::internal)?,
                        timeframe,
                        (self.now)() / 1000,
                    ),
                    stale: daily.stale,
                    error: daily.error,
                });
            }

            return self
                .load_native_kraken_candles(&parsed.id, &parsed.symbol, timeframe)
                .await;
        }

        if is_alpaca_instrument(&parsed) {
            let (Some(alpaca), Some(provider_settings)) =
                (self.alpaca.as_ref(), self.provider_settings.as_ref())
            else {
                return Err(IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Configure Alpaca to continue.",
                ));
            };

            let (config_generation, maybe_config) = provider_settings
                .active_alpaca_config_with_generation()
                .await?;
            let Some(config) = maybe_config else {
                return Err(IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Configure Alpaca to continue.",
                ));
            };

            return self
                .load_native_alpaca_candles(
                    &parsed.id,
                    &parsed.symbol,
                    timeframe,
                    &config,
                    config_generation,
                    provider_settings,
                    alpaca,
                )
                .await;
        }

        Err(IpcError::new(
            IpcErrorCode::ProviderUnavailable,
            format!(
                "No data provider available for instrument \"{}\".",
                parsed.id
            ),
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};

    use tempfile::tempdir;

    use super::*;
    use crate::market::Instrument;
    use crate::providers::kraken::{BoxFuture, FetchKrakenOhlcResult, KrakenApiError};

    const DAY_SECONDS: i64 = 86_400;
    const BASE_TIME: i64 = 1_704_067_200; // 2024-01-01T00:00:00Z

    fn candle(open_time: i64, base_price: f64, is_closed: bool) -> Candle {
        Candle {
            open_time,
            open: base_price,
            high: base_price + 500.0,
            low: base_price - 300.0,
            close: base_price + 200.0,
            volume: 123.5,
            is_closed,
        }
    }

    struct FakeKraken {
        responses: Mutex<VecDeque<Result<FetchKrakenOhlcResult, KrakenApiError>>>,
        recorded_since: Mutex<Vec<Option<i64>>>,
        recorded_timeframes: Mutex<Vec<Timeframe>>,
        calls: AtomicUsize,
    }

    impl FakeKraken {
        fn new(responses: Vec<Result<FetchKrakenOhlcResult, KrakenApiError>>) -> Self {
            Self {
                responses: Mutex::new(responses.into()),
                recorded_since: Mutex::new(Vec::new()),
                recorded_timeframes: Mutex::new(Vec::new()),
                calls: AtomicUsize::new(0),
            }
        }

        fn call_count(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }

        fn since_args(&self) -> Vec<Option<i64>> {
            self.recorded_since.lock().unwrap().clone()
        }
    }

    impl KrakenMarketClient for FakeKraken {
        fn fetch_asset_pairs(&self) -> BoxFuture<'_, Result<Vec<Instrument>, KrakenApiError>> {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn fetch_ohlc(
            &self,
            _pair: String,
            timeframe: Timeframe,
            since: Option<i64>,
        ) -> BoxFuture<'_, Result<FetchKrakenOhlcResult, KrakenApiError>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.recorded_since.lock().unwrap().push(since);
            self.recorded_timeframes.lock().unwrap().push(timeframe);
            let next = self
                .responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(KrakenApiError::new("no mock response")));
            Box::pin(async move { next })
        }
    }

    #[tokio::test]
    async fn kraken_weekly_candles_start_monday_and_aggregate_daily_prices() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let monday = crate::market::days_from_civil(2026, 12, 14) * DAY_SECONDS;
        let kraken = Arc::new(FakeKraken::new(vec![Ok(FetchKrakenOhlcResult {
            candles: (0..5)
                .map(|day| {
                    candle(
                        monday + day * DAY_SECONDS,
                        40_000.0 + day as f64 * 100.0,
                        day < 4,
                    )
                })
                .collect(),
            last: monday + 3 * DAY_SECONDS,
        })]));
        let service = CandleService::with_options(
            db,
            kraken.clone(),
            Arc::new(move || (monday + 4 * DAY_SECONDS + 3600) * 1000),
            DEFAULT_CACHE_TTL_MS,
        );
        let weekly = service.load_candles("KRAKEN:BTC/USD", "1W").await.unwrap();
        assert_eq!(weekly.candles.len(), 1);
        assert_eq!(
            weekly.candles[0],
            Candle {
                open_time: monday,
                open: 40_000.0,
                high: 40_900.0,
                low: 39_700.0,
                close: 40_600.0,
                volume: 617.5,
                is_closed: false,
            }
        );
        assert_eq!(
            *kraken.recorded_timeframes.lock().unwrap(),
            vec![Timeframe::D1]
        );
        assert_eq!(
            service.load_candles("KRAKEN:BTC/USD", "1W").await.unwrap(),
            weekly
        );
        assert_eq!(kraken.call_count(), 1);
    }

    #[tokio::test]
    async fn fetches_persists_closed_candles_and_accumulates_beyond_720_window() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();

        let first_candles: Vec<Candle> = (0..721)
            .map(|i| {
                candle(
                    BASE_TIME + i * DAY_SECONDS,
                    30_000.0 + (i as f64) * 10.0,
                    i < 720,
                )
            })
            .collect();
        let second_candles: Vec<Candle> = (0..721)
            .map(|i| {
                let day = 50 + i;
                candle(
                    BASE_TIME + day * DAY_SECONDS,
                    30_000.0 + (day as f64) * 10.0,
                    i < 720,
                )
            })
            .collect();

        let kraken = Arc::new(FakeKraken::new(vec![
            Ok(FetchKrakenOhlcResult {
                candles: first_candles,
                last: BASE_TIME + 719 * DAY_SECONDS,
            }),
            Ok(FetchKrakenOhlcResult {
                candles: second_candles,
                last: BASE_TIME + 769 * DAY_SECONDS,
            }),
        ]));

        let service = CandleService::with_options(
            db,
            kraken.clone(),
            Arc::new(|| (BASE_TIME + 770 * DAY_SECONDS) * 1_000),
            0, // disable TTL to force second fetch
        );

        let first = service.load_candles("kraken:btc-usd", "1D").await.unwrap();
        assert_eq!(first.instrument, "KRAKEN:BTC/USD");
        assert_eq!(first.timeframe, Timeframe::D1);
        assert!(!first.stale);
        assert_eq!(first.candles.len(), 721);

        let second = service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        assert!(!second.stale);
        assert_eq!(second.candles.len(), 771);
        assert_eq!(second.candles[0].open_time, BASE_TIME);
        assert_eq!(second.candles[769].open_time, BASE_TIME + 769 * DAY_SECONDS);
        assert!(second.candles[769].is_closed);
        assert_eq!(second.candles[770].open_time, BASE_TIME + 770 * DAY_SECONDS);
        assert!(!second.candles[770].is_closed);
        assert_eq!(
            kraken.since_args(),
            vec![None, Some(BASE_TIME + 719 * DAY_SECONDS)]
        );
    }

    #[tokio::test]
    async fn serves_from_ttl_cache_when_closed_history_is_up_to_date() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let clock = Arc::new(AtomicI64::new((BASE_TIME + 2 * DAY_SECONDS + 100) * 1_000));

        let kraken = Arc::new(FakeKraken::new(vec![Ok(FetchKrakenOhlcResult {
            candles: vec![
                candle(BASE_TIME, 40_000.0, true),
                candle(BASE_TIME + DAY_SECONDS, 41_000.0, true),
                candle(BASE_TIME + 2 * DAY_SECONDS, 42_000.0, false),
            ],
            last: BASE_TIME + DAY_SECONDS,
        })]));

        let clock_ref = Arc::clone(&clock);
        let service = CandleService::with_options(
            db,
            kraken.clone(),
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
            DEFAULT_CACHE_TTL_MS,
        );

        let first = service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        assert_eq!(first.candles.len(), 3);
        assert_eq!(kraken.call_count(), 1);

        clock.fetch_add(10_000, Ordering::SeqCst);
        let second = service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        assert_eq!(second.candles.len(), 3);
        assert_eq!(kraken.call_count(), 1);
    }

    #[tokio::test]
    async fn falls_back_to_stale_cached_closed_candles_and_synthesizes_1m_from_1d() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();

        let kraken = Arc::new(FakeKraken::new(vec![
            Ok(FetchKrakenOhlcResult {
                candles: vec![
                    candle(BASE_TIME, 40_000.0, true),                     // 2024-01-01
                    candle(BASE_TIME + DAY_SECONDS, 41_000.0, true),       // 2024-01-02
                    candle(BASE_TIME + 31 * DAY_SECONDS, 45_000.0, false), // 2024-02-01 forming
                ],
                last: BASE_TIME + DAY_SECONDS,
            }),
            Err(KrakenApiError::http_status("OHLC", 429)),
        ]));

        let service = CandleService::with_options(
            db,
            kraken,
            Arc::new(|| (BASE_TIME + 31 * DAY_SECONDS) * 1_000),
            0,
        );

        let fresh_monthly = service.load_candles("KRAKEN:BTC/USD", "1M").await.unwrap();
        assert_eq!(fresh_monthly.timeframe, Timeframe::M1);
        assert!(!fresh_monthly.stale);
        assert_eq!(fresh_monthly.candles.len(), 2);
        assert!(fresh_monthly.candles[0].is_closed);
        assert!(!fresh_monthly.candles[1].is_closed);
        assert_eq!(fresh_monthly.candles[0].volume, 247.0);

        let stale_monthly = service.load_candles("KRAKEN:BTC/USD", "1M").await.unwrap();
        assert_eq!(stale_monthly.timeframe, Timeframe::M1);
        assert!(stale_monthly.stale);
        assert!(stale_monthly.error.as_deref().unwrap().contains("HTTP 429"));
        // Only the 2 closed Jan candles were persisted -> 1 closed monthly candle
        assert_eq!(stale_monthly.candles.len(), 1);
        assert!(stale_monthly.candles[0].is_closed);
    }

    #[tokio::test]
    async fn rejects_invalid_inputs_unavailable_providers_and_cold_upstream_failures() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![Err(KrakenApiError::new(
            "network down",
        ))]));
        let service = CandleService::new(db, kraken);

        let bad_inst = service.load_candles("", "1D").await.unwrap_err();
        assert_eq!(bad_inst.code, IpcErrorCode::InvalidInput);

        let bad_tf = service
            .load_candles("KRAKEN:BTC/USD", "5M")
            .await
            .unwrap_err();
        assert_eq!(bad_tf.code, IpcErrorCode::InvalidInput);

        let unavailable = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap_err();
        assert_eq!(unavailable.code, IpcErrorCode::ProviderUnavailable);

        let cold_fail = service
            .load_candles("KRAKEN:BTC/USD", "1D")
            .await
            .unwrap_err();
        assert_eq!(cold_fail.code, IpcErrorCode::ProviderFailure);
        assert!(cold_fail.message.contains("network down"));
    }

    struct FakeAlpaca {
        responses: Mutex<VecDeque<Result<Vec<Candle>, crate::providers::alpaca::AlpacaApiError>>>,
        recorded_calls: Mutex<Vec<(String, Timeframe, Option<i64>)>>,
    }

    impl FakeAlpaca {
        fn new(
            responses: Vec<Result<Vec<Candle>, crate::providers::alpaca::AlpacaApiError>>,
        ) -> Self {
            Self {
                responses: Mutex::new(responses.into()),
                recorded_calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<(String, Timeframe, Option<i64>)> {
            self.recorded_calls.lock().unwrap().clone()
        }
    }

    impl AlpacaMarketClient for FakeAlpaca {
        fn fetch_assets(
            &self,
            _config: &AlpacaRuntimeConfig,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>,
        > {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn fetch_bars(
            &self,
            _config: &AlpacaRuntimeConfig,
            symbol: String,
            timeframe: Timeframe,
            since: Option<i64>,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<Candle>, crate::providers::alpaca::AlpacaApiError>,
        > {
            self.recorded_calls
                .lock()
                .unwrap()
                .push((symbol, timeframe, since));
            let next = self
                .responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| {
                    Err(crate::providers::alpaca::AlpacaApiError::ProviderFailure(
                        "no mock alpaca response".to_string(),
                    ))
                });
            Box::pin(async move { next })
        }
    }

    struct BlockingFirstAlpaca {
        started: Arc<tokio::sync::Notify>,
        release: Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Receiver<()>>>>,
        first_bars: Vec<Candle>,
        second_bars: Vec<Candle>,
        calls: AtomicUsize,
    }

    impl AlpacaMarketClient for BlockingFirstAlpaca {
        fn fetch_assets(
            &self,
            _config: &AlpacaRuntimeConfig,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>,
        > {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn fetch_bars(
            &self,
            _config: &AlpacaRuntimeConfig,
            _symbol: String,
            _timeframe: Timeframe,
            _since: Option<i64>,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<Candle>, crate::providers::alpaca::AlpacaApiError>,
        > {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            let started = Arc::clone(&self.started);
            let release = Arc::clone(&self.release);
            let bars = if call == 0 {
                self.first_bars.clone()
            } else {
                self.second_bars.clone()
            };
            Box::pin(async move {
                if call == 0 {
                    started.notify_one();
                    if let Some(rx) = release.lock().await.take() {
                        let _ = rx.await;
                    }
                }
                Ok(bars)
            })
        }
    }

    struct AlwaysValidAlpaca;

    impl crate::provider_settings::AlpacaCredentialValidator for AlwaysValidAlpaca {
        fn validate(
            &self,
            _config: &AlpacaRuntimeConfig,
        ) -> crate::provider_settings::validator::BoxFuture<
            '_,
            Result<(), crate::provider_settings::AlpacaValidationError>,
        > {
            Box::pin(async { Ok(()) })
        }
    }

    async fn configure_alpaca(
        provider_settings: &ProviderSettingsService,
        feed: &str,
        paper: bool,
    ) {
        provider_settings
            .apply_configuration(crate::provider_settings::ProviderConfigurationInput {
                credentials: Some(crate::provider_settings::AlpacaCredentialsInput {
                    key_id: "PK_1".to_string(),
                    secret_key: "SK_1".to_string(),
                }),
                feed: feed.to_string(),
                paper,
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn loads_native_alpaca_timeframes_including_native_1m_and_caches_in_sqlite() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![
                candle(BASE_TIME, 180.0, true),
                candle(BASE_TIME + 31 * DAY_SECONDS, 190.0, false),
            ]),
            Ok(vec![candle(BASE_TIME, 185.0, true)]),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db,
            kraken,
            alpaca.clone(),
            provider_settings,
            Arc::new(|| (BASE_TIME + 35 * DAY_SECONDS) * 1_000),
            DEFAULT_CACHE_TTL_MS,
        );

        let monthly = service.load_candles("nasdaq:aapl", "1M").await.unwrap();
        assert_eq!(monthly.instrument, "NASDAQ:AAPL");
        assert_eq!(monthly.timeframe, Timeframe::M1);
        assert!(!monthly.stale);
        assert_eq!(monthly.candles.len(), 2);

        let daily = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert_eq!(daily.timeframe, Timeframe::D1);
        assert_eq!(daily.candles.len(), 1);

        // Verify Alpaca 1M requested native Timeframe::M1 (not 1D rollup!)
        assert_eq!(
            alpaca.calls(),
            vec![
                ("AAPL".to_string(), Timeframe::M1, None),
                ("AAPL".to_string(), Timeframe::D1, None),
            ]
        );
    }

    #[tokio::test]
    async fn detects_material_close_revision_refetches_full_history_and_replaces_scoped_cache_transactionally()
     {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![Ok(FetchKrakenOhlcResult {
            candles: vec![candle(BASE_TIME, 40_000.0, true)],
            last: BASE_TIME,
        })]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            // Seed another timeframe (1W) on the same Stock to verify scoped replacement
            Ok(vec![candle(BASE_TIME, 380.0, true)]),
            // Initial pre-split 1D history (close = 400.0 + 200.0 = 600.0)
            Ok(vec![
                candle(BASE_TIME, 390.0, true),
                candle(BASE_TIME + DAY_SECONDS, 400.0, true),
            ]),
            // Incremental sync detects split-adjusted overlap at BASE_TIME + DAY_SECONDS (close = 150.0 vs cached 600.0)
            Ok(vec![
                candle(BASE_TIME + DAY_SECONDS, 100.0, true),
                candle(BASE_TIME + 2 * DAY_SECONDS, 102.0, true),
            ]),
            // Full refetch returns complete post-split series
            Ok(vec![
                candle(BASE_TIME, 97.5, true),
                candle(BASE_TIME + DAY_SECONDS, 100.0, true),
                candle(BASE_TIME + 2 * DAY_SECONDS, 102.0, true),
            ]),
        ]));

        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db.clone(),
            kraken,
            alpaca.clone(),
            provider_settings,
            Arc::new(|| (BASE_TIME + 3 * DAY_SECONDS) * 1_000),
            0, // disable TTL to trigger incremental sync
        );

        // Seed Kraken 1D and a Drawing so we can verify they remain untouched
        service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        db.transaction(|tx| {
            tx.execute(
                "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                 VALUES ('d-split', 'NASDAQ:AAPL', 'ray', '[]', '{}', 1000, 1000)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            Ok(())
        })
        .await
        .unwrap();

        // Seed NASDAQ:AAPL 1W so we can verify replacement is scoped to (instrument, timeframe)
        service.load_candles("NASDAQ:AAPL", "1W").await.unwrap();

        let initial = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert_eq!(initial.candles[0].open, 390.0);

        let replaced = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert!(!replaced.stale);
        assert_eq!(replaced.candles.len(), 3);
        assert_eq!(replaced.candles[0].open, 97.5);
        assert_eq!(replaced.candles[1].open, 100.0);
        assert_eq!(replaced.candles[2].open, 102.0);

        // Verify call sequence: 1W seed, initial 1D (None), incremental 1D (Some(t1)), full refetch 1D (None)
        assert_eq!(
            alpaca.calls(),
            vec![
                ("AAPL".to_string(), Timeframe::W1, None),
                ("AAPL".to_string(), Timeframe::D1, None),
                (
                    "AAPL".to_string(),
                    Timeframe::D1,
                    Some(BASE_TIME + DAY_SECONDS)
                ),
                ("AAPL".to_string(), Timeframe::D1, None),
            ]
        );

        // Kraken candles, other Stock timeframes (1W), and Drawings remain intact
        let (kraken_count, aapl_1w_count, drawing_count): (i64, i64, i64) = db
            .execute(|conn| {
                let k: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM candles WHERE instrument = 'KRAKEN:BTC/USD'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let w: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL' AND timeframe = '1W'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let d: i64 = conn
                    .query_row("SELECT COUNT(*) FROM drawings", [], |r| r.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((k, w, d))
            })
            .await
            .unwrap();
        assert_eq!(kraken_count, 1);
        assert_eq!(aapl_1w_count, 1);
        assert_eq!(drawing_count, 1);
    }

    #[tokio::test]
    async fn failed_split_replacement_preserves_prior_cached_candles_as_stale() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![
                candle(BASE_TIME, 390.0, true),
                candle(BASE_TIME + DAY_SECONDS, 400.0, true),
            ]),
            // Incremental detects split revision
            Ok(vec![candle(BASE_TIME + DAY_SECONDS, 100.0, true)]),
            // Full refetch fails
            Err(crate::providers::alpaca::AlpacaApiError::RateLimited {
                endpoint: "bars".to_string(),
            }),
        ]));

        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db,
            kraken,
            alpaca,
            provider_settings,
            Arc::new(|| (BASE_TIME + 3 * DAY_SECONDS) * 1_000),
            0,
        );

        service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        let fallback = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert!(fallback.stale);
        assert!(fallback.error.as_deref().unwrap().contains("429"));
        assert_eq!(fallback.candles.len(), 2);
        assert_eq!(fallback.candles[0].open, 390.0);
        assert_eq!(fallback.candles[1].open, 400.0);
    }

    #[tokio::test]
    async fn obsolete_pre_feed_change_fetch_cannot_overwrite_newer_config_cache() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let started = Arc::new(tokio::sync::Notify::new());
        let (release_tx, release_rx) = tokio::sync::oneshot::channel();
        let alpaca = Arc::new(BlockingFirstAlpaca {
            started: Arc::clone(&started),
            release: Arc::new(tokio::sync::Mutex::new(Some(release_rx))),
            first_bars: vec![candle(BASE_TIME, 111.0, true)],
            second_bars: vec![candle(BASE_TIME, 222.0, true)],
            calls: AtomicUsize::new(0),
        });

        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db.clone(),
            kraken,
            alpaca,
            provider_settings.clone(),
            Arc::new(|| (BASE_TIME + 2 * DAY_SECONDS) * 1_000),
            DEFAULT_CACHE_TTL_MS,
        );

        let service_first = service.clone();
        let first_task =
            tokio::spawn(async move { service_first.load_candles("NASDAQ:AAPL", "1D").await });

        started.notified().await;

        // Change feed while first fetch is in flight
        configure_alpaca(&provider_settings, "iex", true).await;
        service.invalidate_alpaca_sync_state();

        // Release obsolete first fetch -> must fail and must NOT write 111.0 into SQLite
        let _ = release_tx.send(());
        let first_res = first_task.await.unwrap();
        assert!(first_res.is_err());

        let count_after_obsolete: i64 = db
            .execute(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|_| PersistenceError::QueryFailed)
            })
            .await
            .unwrap();
        assert_eq!(count_after_obsolete, 0);

        // Fresh load under new feed succeeds and writes 222.0
        let fresh = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert_eq!(fresh.candles.len(), 1);
        assert_eq!(fresh.candles[0].open, 222.0);
    }

    #[tokio::test]
    async fn maps_unconfigured_auth_and_feed_errors_on_cold_stock_load() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Err(crate::providers::alpaca::AlpacaApiError::AuthenticationFailed),
            Err(crate::providers::alpaca::AlpacaApiError::FeedAccessDenied {
                feed: crate::provider_settings::AlpacaFeed::Sip,
            }),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));

        let service = CandleService::with_providers(db, kraken, alpaca, provider_settings.clone());

        let unconfigured = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap_err();
        assert_eq!(unconfigured.code, IpcErrorCode::ProviderUnavailable);

        configure_alpaca(&provider_settings, "sip", false).await;
        let auth_err = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap_err();
        assert_eq!(auth_err.code, IpcErrorCode::ProviderAuthenticationFailed);

        let feed_err = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap_err();
        assert_eq!(feed_err.code, IpcErrorCode::ProviderFeedAccessDenied);
    }

    #[tokio::test]
    async fn clearing_credentials_rejects_stock_loads_while_retaining_cached_candles_and_kraken() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![Ok(FetchKrakenOhlcResult {
            candles: vec![candle(BASE_TIME, 40_000.0, true)],
            last: BASE_TIME,
        })]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![Ok(vec![candle(
            BASE_TIME, 180.0, true,
        )])]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db.clone(),
            kraken,
            alpaca,
            provider_settings.clone(),
            Arc::new(|| (BASE_TIME + 2 * DAY_SECONDS) * 1_000),
            DEFAULT_CACHE_TTL_MS,
        );

        let aapl = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert_eq!(aapl.candles.len(), 1);

        provider_settings.clear_credentials().await.unwrap();
        service.invalidate_alpaca_sync_state();

        let err = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap_err();
        assert_eq!(err.code, IpcErrorCode::ProviderUnavailable);
        assert!(err.message.contains("Configure Alpaca to continue"));

        // Cached Stock candles remain in SQLite, and Kraken continues working
        let cached_aapl_count: i64 = db
            .execute(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|_| PersistenceError::QueryFailed)
            })
            .await
            .unwrap();
        assert_eq!(cached_aapl_count, 1);

        let btc = service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        assert_eq!(btc.candles.len(), 1);
    }

    #[tokio::test]
    async fn alpaca_historical_replacement_awaits_confirmed_invalidation_before_exposing_resumable_baseline()
     {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![
                candle(BASE_TIME, 390.0, true),
                candle(BASE_TIME + DAY_SECONDS, 400.0, true),
            ]),
            // Incremental sync detects split-adjusted close revision
            Ok(vec![candle(BASE_TIME + DAY_SECONDS, 100.0, true)]),
            // Full refetch returns post-split series
            Ok(vec![
                candle(BASE_TIME, 97.5, true),
                candle(BASE_TIME + DAY_SECONDS, 100.0, true),
            ]),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db,
            kraken,
            alpaca,
            provider_settings,
            Arc::new(|| (BASE_TIME + 3 * DAY_SECONDS) * 1_000),
            0,
        );

        let hook_started = Arc::new(tokio::sync::Notify::new());
        let (confirm_tx, confirm_rx) = tokio::sync::oneshot::channel::<Result<(), IpcError>>();
        let confirm_rx = Arc::new(tokio::sync::Mutex::new(Some(confirm_rx)));
        let recorded_calls = Arc::new(Mutex::new(Vec::<(String, Timeframe, u64)>::new()));

        let hook_started_clone = Arc::clone(&hook_started);
        let confirm_rx_clone = Arc::clone(&confirm_rx);
        let recorded_clone = Arc::clone(&recorded_calls);
        service.register_live_invalidation_hook(Arc::new(
            move |instrument, timeframe, invalidation_gen| {
                recorded_clone
                    .lock()
                    .unwrap()
                    .push((instrument, timeframe, invalidation_gen));
                let started = Arc::clone(&hook_started_clone);
                let rx_holder = Arc::clone(&confirm_rx_clone);
                Box::pin(async move {
                    started.notify_one();
                    if let Some(rx) = rx_holder.lock().await.take() {
                        rx.await.unwrap_or(Ok(()))
                    } else {
                        Ok(())
                    }
                })
            },
        ));

        // Initial seed
        service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();

        // Trigger split replacement in a task so we can assert it blocks until invalidation is confirmed
        let service_for_task = service.clone();
        let mut replace_task =
            tokio::spawn(async move { service_for_task.load_candles("NASDAQ:AAPL", "1D").await });

        hook_started.notified().await;
        tokio::task::yield_now().await;
        assert!(
            !replace_task.is_finished(),
            "load_candles must not expose a resumable baseline before invalidation is confirmed"
        );

        let _ = confirm_tx.send(Ok(()));
        let replaced = (&mut replace_task).await.unwrap().unwrap();
        assert!(!replaced.stale);
        assert_eq!(replaced.candles[0].open, 97.5);
        assert_eq!(
            recorded_calls.lock().unwrap().as_slice(),
            &[("NASDAQ:AAPL".to_string(), Timeframe::D1, 1)]
        );
    }

    #[tokio::test]
    async fn alpaca_historical_replacement_refuses_resumable_baseline_when_invalidation_fails() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![
                candle(BASE_TIME, 390.0, true),
                candle(BASE_TIME + DAY_SECONDS, 400.0, true),
            ]),
            // Incremental sync detects split-adjusted close revision
            Ok(vec![candle(BASE_TIME + DAY_SECONDS, 100.0, true)]),
            // Full refetch returns post-split series
            Ok(vec![
                candle(BASE_TIME, 97.5, true),
                candle(BASE_TIME + DAY_SECONDS, 100.0, true),
            ]),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db,
            kraken,
            alpaca,
            provider_settings,
            Arc::new(|| (BASE_TIME + 3 * DAY_SECONDS) * 1_000),
            0,
        );

        service.register_live_invalidation_hook(Arc::new(|_instrument, _timeframe, _gen| {
            Box::pin(async {
                Err(IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Alpaca live invalidation unavailable",
                ))
            })
        }));

        service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        let response = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert!(
            response.stale,
            "must refuse resumable baseline (stale must be true) when invalidation cannot be confirmed"
        );
        assert!(response.error.is_some());
        assert_eq!(response.candles.len(), 2);
        assert_eq!(response.candles[0].open, 97.5);
    }

    #[tokio::test]
    async fn obsolete_in_flight_alpaca_history_cannot_write_into_sqlite_after_feed_change() {
        use tokio::sync::{Notify, oneshot};

        struct BlockingFirstAlpaca {
            started: Arc<Notify>,
            release: Arc<tokio::sync::Mutex<Option<oneshot::Receiver<()>>>>,
            calls: AtomicUsize,
        }

        impl AlpacaMarketClient for BlockingFirstAlpaca {
            fn fetch_assets(
                &self,
                _config: &AlpacaRuntimeConfig,
            ) -> crate::providers::alpaca::BoxFuture<
                '_,
                Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>,
            > {
                Box::pin(async { Ok(vec![]) })
            }

            fn fetch_bars(
                &self,
                _config: &AlpacaRuntimeConfig,
                _symbol: String,
                _timeframe: Timeframe,
                _since: Option<i64>,
            ) -> crate::providers::alpaca::BoxFuture<
                '_,
                Result<Vec<Candle>, crate::providers::alpaca::AlpacaApiError>,
            > {
                let call = self.calls.fetch_add(1, Ordering::SeqCst);
                let started = Arc::clone(&self.started);
                let release = Arc::clone(&self.release);
                Box::pin(async move {
                    if call == 0 {
                        started.notify_one();
                        if let Some(rx) = release.lock().await.take() {
                            let _ = rx.await;
                        }
                        return Ok(vec![candle(BASE_TIME, 111.0, true)]);
                    }
                    Ok(vec![candle(BASE_TIME, 222.0, true)])
                })
            }
        }

        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![]));
        let started = Arc::new(Notify::new());
        let (release_tx, release_rx) = oneshot::channel();
        let alpaca = Arc::new(BlockingFirstAlpaca {
            started: Arc::clone(&started),
            release: Arc::new(tokio::sync::Mutex::new(Some(release_rx))),
            calls: AtomicUsize::new(0),
        });
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        configure_alpaca(&provider_settings, "delayed_sip", true).await;

        let service = CandleService::with_providers_and_options(
            db.clone(),
            kraken,
            alpaca,
            provider_settings.clone(),
            Arc::new(|| (BASE_TIME + 2 * DAY_SECONDS) * 1_000),
            DEFAULT_CACHE_TTL_MS,
        );

        let svc_for_task = service.clone();
        let in_flight =
            tokio::spawn(async move { svc_for_task.load_candles("NASDAQ:AAPL", "1D").await });
        started.notified().await;

        // Feed changes delayed_sip -> iex while the delayed_sip history fetch is still in flight.
        configure_alpaca(&provider_settings, "iex", true).await;
        service.invalidate_alpaca_sync_state();

        // Release obsolete delayed_sip fetch -> must fail and write ZERO candles into SQLite.
        let _ = release_tx.send(());
        let err = in_flight.await.unwrap().unwrap_err();
        assert_eq!(err.code, IpcErrorCode::ProviderFailure);

        let cached_after_obsolete: i64 = db
            .execute(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|_| PersistenceError::QueryFailed)
            })
            .await
            .unwrap();
        assert_eq!(cached_after_obsolete, 0);

        // Fresh post-change IEX fetch succeeds and persists cleanly.
        let fresh = service.load_candles("NASDAQ:AAPL", "1D").await.unwrap();
        assert_eq!(fresh.candles.len(), 1);
        assert_eq!(fresh.candles[0].open, 222.0);
    }
}
