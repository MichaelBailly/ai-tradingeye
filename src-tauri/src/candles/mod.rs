use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use rusqlite::params;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{
    Candle, CandlesResponse, Timeframe, get_utc_month_start_seconds, now_millis,
    parse_instrument_id, rollup_daily_candles_to_monthly,
};
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::providers::kraken::KrakenMarketClient;

pub const DEFAULT_CACHE_TTL_MS: i64 = 30_000;

#[derive(Debug, Clone)]
struct SyncMetadata {
    synced_at_ms: i64,
    forming_candles: Vec<Candle>,
}

#[derive(Clone)]
pub struct CandleService {
    db: DatabaseWorker,
    kraken: Arc<dyn KrakenMarketClient>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    cache_ttl_ms: i64,
    sync_by_key: Arc<Mutex<HashMap<String, SyncMetadata>>>,
}

impl std::fmt::Debug for CandleService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CandleService")
            .field("cache_ttl_ms", &self.cache_ttl_ms)
            .finish_non_exhaustive()
    }
}

impl CandleService {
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
            db,
            kraken,
            now,
            cache_ttl_ms,
            sync_by_key: Arc::new(Mutex::new(HashMap::new())),
        }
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

        if parsed.exchange != "KRAKEN" {
            return Err(IpcError::new(
                IpcErrorCode::ProviderUnavailable,
                format!(
                    "No data provider available for instrument \"{}\".",
                    parsed.id
                ),
            ));
        }

        if timeframe == Timeframe::M1 {
            let daily = self
                .load_native_kraken_candles(&parsed.id, &parsed.symbol, Timeframe::D1)
                .await?;
            return Ok(CandlesResponse {
                instrument: daily.instrument,
                timeframe: Timeframe::M1,
                candles: rollup_daily_candles_to_monthly(&daily.candles),
                stale: daily.stale,
                error: daily.error,
            });
        }

        self.load_native_kraken_candles(&parsed.id, &parsed.symbol, timeframe)
            .await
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
        calls: AtomicUsize,
    }

    impl FakeKraken {
        fn new(responses: Vec<Result<FetchKrakenOhlcResult, KrakenApiError>>) -> Self {
            Self {
                responses: Mutex::new(responses.into()),
                recorded_since: Mutex::new(Vec::new()),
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
            _timeframe: Timeframe,
            since: Option<i64>,
        ) -> BoxFuture<'_, Result<FetchKrakenOhlcResult, KrakenApiError>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.recorded_since.lock().unwrap().push(since);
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
}
