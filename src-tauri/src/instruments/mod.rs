use std::collections::BTreeMap;
use std::sync::Arc;

use rusqlite::params;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{
    AssetClass, DataProvider, Instrument, InstrumentsResponse, ProviderAvailability,
    filter_and_rank_instruments, now_millis, rank_instruments,
};
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::provider_settings::ProviderSettingsService;
use crate::providers::alpaca::AlpacaMarketClient;
use crate::providers::kraken::KrakenMarketClient;

pub const INSTRUMENT_CATALOG_TTL_MS: i64 = 24 * 60 * 60 * 1_000;
pub const ALPACA_UNCONFIGURED_REASON: &str = "Configure Alpaca in settings to enable US Stocks";

#[derive(Clone)]
pub struct InstrumentService {
    db: DatabaseWorker,
    kraken: Arc<dyn KrakenMarketClient>,
    alpaca: Option<Arc<dyn AlpacaMarketClient>>,
    provider_settings: Option<ProviderSettingsService>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl std::fmt::Debug for InstrumentService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("InstrumentService").finish_non_exhaustive()
    }
}

impl InstrumentService {
    pub fn new(db: DatabaseWorker, kraken: Arc<dyn KrakenMarketClient>) -> Self {
        Self::with_clock(db, kraken, Arc::new(now_millis))
    }

    pub fn with_clock(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            db,
            kraken,
            alpaca: None,
            provider_settings: None,
            now,
        }
    }

    pub fn with_providers(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        alpaca: Arc<dyn AlpacaMarketClient>,
        provider_settings: ProviderSettingsService,
    ) -> Self {
        Self::with_providers_and_clock(db, kraken, alpaca, provider_settings, Arc::new(now_millis))
    }

    pub fn with_providers_and_clock(
        db: DatabaseWorker,
        kraken: Arc<dyn KrakenMarketClient>,
        alpaca: Arc<dyn AlpacaMarketClient>,
        provider_settings: ProviderSettingsService,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            db,
            kraken,
            alpaca: Some(alpaca),
            provider_settings: Some(provider_settings),
            now,
        }
    }

    async fn read_cached_by_provider(
        &self,
        provider: DataProvider,
    ) -> Result<(Vec<Instrument>, Option<i64>), PersistenceError> {
        let provider_str = provider.as_str().to_string();
        self.db
            .execute(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, provider, asset_class, exchange, symbol, display_name, base, quote, wire_symbol, price_decimals, volume_decimals, updated_at
                         FROM instruments
                         WHERE provider = ?1",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let rows = stmt
                    .query_map(params![provider_str], |row| {
                        let provider_raw: String = row.get(1)?;
                        let asset_class_raw: String = row.get(2)?;
                        let updated_at: i64 = row.get(11)?;
                        Ok((
                            Instrument {
                                id: row.get(0)?,
                                provider: DataProvider::parse(&provider_raw)
                                    .unwrap_or(DataProvider::Kraken),
                                asset_class: AssetClass::parse(&asset_class_raw)
                                    .unwrap_or(AssetClass::Crypto),
                                exchange: row.get(3)?,
                                symbol: row.get(4)?,
                                display_name: row.get(5)?,
                                base: row.get(6)?,
                                quote: row.get(7)?,
                                wire_symbol: row.get(8)?,
                                price_decimals: row.get(9)?,
                                volume_decimals: row.get(10)?,
                            },
                            updated_at,
                        ))
                    })
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let mut instruments = Vec::new();
                let mut max_updated_at: Option<i64> = None;

                for row in rows {
                    let (instrument, updated_at) =
                        row.map_err(|_| PersistenceError::QueryFailed)?;
                    max_updated_at = Some(match max_updated_at {
                        Some(prev) => prev.max(updated_at),
                        None => updated_at,
                    });
                    instruments.push(instrument);
                }

                Ok((instruments, max_updated_at))
            })
            .await
    }

    async fn replace_cached_for_provider(
        &self,
        provider: DataProvider,
        fresh: Vec<Instrument>,
        synced_at: i64,
    ) -> Result<(), PersistenceError> {
        let provider_str = provider.as_str().to_string();
        self.db
            .transaction(move |tx| {
                tx.execute(
                    "DELETE FROM instruments WHERE provider = ?1",
                    params![provider_str],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;

                let mut stmt = tx
                    .prepare(
                        "INSERT INTO instruments (id, provider, asset_class, exchange, symbol, display_name, base, quote, wire_symbol, price_decimals, volume_decimals, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                for item in fresh {
                    stmt.execute(params![
                        item.id,
                        item.provider.as_str(),
                        item.asset_class.as_str(),
                        item.exchange,
                        item.symbol,
                        item.display_name,
                        item.base,
                        item.quote,
                        item.wire_symbol,
                        item.price_decimals,
                        item.volume_decimals,
                        synced_at
                    ])
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                Ok(())
            })
            .await
    }

    async fn replace_cached_for_provider_fenced(
        &self,
        provider: DataProvider,
        fresh: Vec<Instrument>,
        synced_at: i64,
        provider_settings: &ProviderSettingsService,
        expected_generation: u64,
    ) -> Result<bool, PersistenceError> {
        let provider_str = provider.as_str().to_string();
        let settings = provider_settings.clone();
        self.db
            .transaction(move |tx| {
                if settings.current_generation() != expected_generation {
                    return Ok(false);
                }

                tx.execute(
                    "DELETE FROM instruments WHERE provider = ?1",
                    params![provider_str],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;

                let mut stmt = tx
                    .prepare(
                        "INSERT INTO instruments (id, provider, asset_class, exchange, symbol, display_name, base, quote, wire_symbol, price_decimals, volume_decimals, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                for item in fresh {
                    stmt.execute(params![
                        item.id,
                        item.provider.as_str(),
                        item.asset_class.as_str(),
                        item.exchange,
                        item.symbol,
                        item.display_name,
                        item.base,
                        item.quote,
                        item.wire_symbol,
                        item.price_decimals,
                        item.volume_decimals,
                        synced_at
                    ])
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                Ok(true)
            })
            .await
    }

    fn provider_metadata(alpaca_available: bool) -> BTreeMap<String, ProviderAvailability> {
        let mut providers = BTreeMap::new();
        providers.insert(
            DataProvider::Kraken.as_str().to_string(),
            ProviderAvailability {
                available: true,
                reason: None,
            },
        );
        providers.insert(
            DataProvider::Alpaca.as_str().to_string(),
            if alpaca_available {
                ProviderAvailability {
                    available: true,
                    reason: None,
                }
            } else {
                ProviderAvailability {
                    available: false,
                    reason: Some(ALPACA_UNCONFIGURED_REASON.to_string()),
                }
            },
        );
        providers
    }

    fn update_latest_synced_at(latest: &mut Option<i64>, candidate: Option<i64>) {
        if let Some(ts) = candidate {
            *latest = Some(match *latest {
                Some(prev) => prev.max(ts),
                None => ts,
            });
        }
    }

    pub async fn list_instruments(
        &self,
        query: Option<&str>,
    ) -> Result<InstrumentsResponse, IpcError> {
        let mut all_instruments = Vec::new();
        let mut any_stale = false;
        let mut latest_synced_at: Option<i64> = None;
        let mut errors: Vec<String> = Vec::new();
        let mut first_ipc_error: Option<IpcError> = None;

        // 1. Kraken (always available)
        let (kraken_cached, kraken_synced_at) =
            self.read_cached_by_provider(DataProvider::Kraken).await?;
        let current_time = (self.now)();

        if !kraken_cached.is_empty()
            && kraken_synced_at
                .is_some_and(|ts| current_time.saturating_sub(ts) < INSTRUMENT_CATALOG_TTL_MS)
        {
            all_instruments.extend(kraken_cached);
            Self::update_latest_synced_at(&mut latest_synced_at, kraken_synced_at);
        } else {
            match self.kraken.fetch_asset_pairs().await {
                Ok(fresh) => {
                    let synced_at = (self.now)();
                    self.replace_cached_for_provider(
                        DataProvider::Kraken,
                        fresh.clone(),
                        synced_at,
                    )
                    .await?;
                    all_instruments.extend(fresh);
                    Self::update_latest_synced_at(&mut latest_synced_at, Some(synced_at));
                }
                Err(err) => {
                    if !kraken_cached.is_empty() {
                        any_stale = true;
                        errors.push(err.message);
                        all_instruments.extend(kraken_cached);
                        Self::update_latest_synced_at(&mut latest_synced_at, kraken_synced_at);
                    } else {
                        any_stale = true;
                        errors.push(err.message.clone());
                        if first_ipc_error.is_none() {
                            first_ipc_error = Some(IpcError::from(err));
                        }
                    }
                }
            }
        }

        // 2. Alpaca (available when configured via ProviderSettingsService)
        let mut alpaca_available = false;
        if let (Some(alpaca), Some(provider_settings)) =
            (self.alpaca.as_ref(), self.provider_settings.as_ref())
        {
            let (config_generation, maybe_config) = provider_settings
                .active_alpaca_config_with_generation()
                .await?;
            if let Some(config) = maybe_config {
                alpaca_available = true;
                let (alpaca_cached, alpaca_synced_at) =
                    self.read_cached_by_provider(DataProvider::Alpaca).await?;
                let now_for_alpaca = (self.now)();

                if !alpaca_cached.is_empty()
                    && alpaca_synced_at.is_some_and(|ts| {
                        now_for_alpaca.saturating_sub(ts) < INSTRUMENT_CATALOG_TTL_MS
                    })
                {
                    all_instruments.extend(alpaca_cached);
                    Self::update_latest_synced_at(&mut latest_synced_at, alpaca_synced_at);
                } else {
                    match alpaca.fetch_assets(&config).await {
                        Ok(fresh) => {
                            let synced_at = (self.now)();
                            let committed = self
                                .replace_cached_for_provider_fenced(
                                    DataProvider::Alpaca,
                                    fresh.clone(),
                                    synced_at,
                                    provider_settings,
                                    config_generation,
                                )
                                .await?;
                            if committed {
                                all_instruments.extend(fresh);
                                Self::update_latest_synced_at(
                                    &mut latest_synced_at,
                                    Some(synced_at),
                                );
                            } else {
                                any_stale = true;
                            }
                        }
                        Err(err) => {
                            if provider_settings.current_generation() != config_generation {
                                any_stale = true;
                            } else if !alpaca_cached.is_empty() {
                                any_stale = true;
                                errors.push(err.to_string());
                                all_instruments.extend(alpaca_cached);
                                Self::update_latest_synced_at(
                                    &mut latest_synced_at,
                                    alpaca_synced_at,
                                );
                            } else {
                                any_stale = true;
                                errors.push(err.to_string());
                                if first_ipc_error.is_none() {
                                    first_ipc_error = Some(IpcError::from(err));
                                }
                            }
                        }
                    }
                }
            }
        }

        if all_instruments.is_empty() && !errors.is_empty() {
            return Err(first_ipc_error.unwrap_or_else(|| {
                IpcError::new(IpcErrorCode::ProviderFailure, errors.join("; "))
            }));
        }

        let instruments = match query.map(str::trim).filter(|q| !q.is_empty()) {
            Some(q) => filter_and_rank_instruments(&all_instruments, q),
            None => rank_instruments(&all_instruments),
        };

        let error = if errors.is_empty() {
            None
        } else {
            Some(errors.join("; "))
        };

        Ok(InstrumentsResponse {
            instruments,
            stale: any_stale,
            synced_at: latest_synced_at,
            providers: Some(Self::provider_metadata(alpaca_available)),
            error,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};

    use tempfile::tempdir;

    use super::*;
    use crate::ipc::IpcErrorCode;
    use crate::market::Timeframe;
    use crate::providers::kraken::{BoxFuture, FetchKrakenOhlcResult, KrakenApiError};

    struct FakeKraken {
        pair_responses: Mutex<VecDeque<Result<Vec<Instrument>, KrakenApiError>>>,
        calls: AtomicUsize,
    }

    impl FakeKraken {
        fn new(responses: Vec<Result<Vec<Instrument>, KrakenApiError>>) -> Self {
            Self {
                pair_responses: Mutex::new(responses.into()),
                calls: AtomicUsize::new(0),
            }
        }

        fn call_count(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl KrakenMarketClient for FakeKraken {
        fn fetch_asset_pairs(&self) -> BoxFuture<'_, Result<Vec<Instrument>, KrakenApiError>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let next = self
                .pair_responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(KrakenApiError::new("no mock response")));
            Box::pin(async move { next })
        }

        fn fetch_ohlc(
            &self,
            _pair: String,
            _timeframe: Timeframe,
            _since: Option<i64>,
        ) -> BoxFuture<'_, Result<FetchKrakenOhlcResult, KrakenApiError>> {
            Box::pin(async { Err(KrakenApiError::new("unused")) })
        }
    }

    fn pair(symbol: &str, base: &str, quote: &str, price_decimals: i64) -> Instrument {
        Instrument {
            id: format!("KRAKEN:{symbol}"),
            provider: DataProvider::Kraken,
            asset_class: AssetClass::Crypto,
            exchange: "KRAKEN".to_string(),
            symbol: symbol.to_string(),
            display_name: symbol.to_string(),
            base: Some(base.to_string()),
            quote: Some(quote.to_string()),
            wire_symbol: symbol.to_string(),
            price_decimals,
            volume_decimals: 8,
        }
    }

    #[tokio::test]
    async fn fetches_caches_and_serves_within_24h_ttl_with_ranking_and_query_filtering() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let kraken = Arc::new(FakeKraken::new(vec![Ok(vec![
            pair("ETH/EUR", "ETH", "EUR", 2),
            pair("BTC/USD", "BTC", "USD", 1),
        ])]));

        let clock_ref = Arc::clone(&clock);
        let service = InstrumentService::with_clock(
            db,
            kraken.clone(),
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        );

        let first = service.list_instruments(None).await.unwrap();
        assert_eq!(kraken.call_count(), 1);
        assert!(!first.stale);
        assert_eq!(first.synced_at, Some(1_700_000_000_000));
        assert_eq!(
            first
                .instruments
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            vec!["KRAKEN:BTC/USD", "KRAKEN:ETH/EUR"]
        );
        let providers = first.providers.as_ref().unwrap();
        assert!(providers["kraken"].available);
        assert!(!providers["alpaca"].available);
        assert!(providers["alpaca"].reason.is_some());

        // Advance 23h 59m — still within 24h TTL
        clock.fetch_add(INSTRUMENT_CATALOG_TTL_MS - 60_000, Ordering::SeqCst);
        let filtered = service.list_instruments(Some("xbt")).await.unwrap();
        assert_eq!(kraken.call_count(), 1);
        assert_eq!(filtered.instruments.len(), 1);
        assert_eq!(filtered.instruments[0].id, "KRAKEN:BTC/USD");
    }

    #[tokio::test]
    async fn refreshes_after_ttl_and_falls_back_to_stale_cache_on_upstream_failure() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));
        let kraken = Arc::new(FakeKraken::new(vec![
            Ok(vec![pair("BTC/USD", "BTC", "USD", 1)]),
            Err(KrakenApiError::http_status("AssetPairs", 503)),
        ]));

        let clock_ref = Arc::clone(&clock);
        let service = InstrumentService::with_clock(
            db,
            kraken.clone(),
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        );

        let seeded = service.list_instruments(None).await.unwrap();
        assert!(!seeded.stale);

        clock.fetch_add(INSTRUMENT_CATALOG_TTL_MS, Ordering::SeqCst);
        let fallback = service.list_instruments(None).await.unwrap();
        assert_eq!(kraken.call_count(), 2);
        assert!(fallback.stale);
        assert!(fallback.error.as_deref().unwrap().contains("HTTP 503"));
        assert_eq!(fallback.instruments.len(), 1);
        assert_eq!(fallback.instruments[0].id, "KRAKEN:BTC/USD");
    }

    #[tokio::test]
    async fn rejects_with_provider_failure_when_upstream_fails_and_cache_is_empty() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let kraken = Arc::new(FakeKraken::new(vec![Err(KrakenApiError::new(
            "network unreachable",
        ))]));

        let service = InstrumentService::new(db, kraken);
        let err = service.list_instruments(None).await.unwrap_err();
        assert_eq!(err.code, IpcErrorCode::ProviderFailure);
        assert!(err.message.contains("network unreachable"));
    }

    struct FakeAlpaca {
        asset_responses:
            Mutex<VecDeque<Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>>>,
        calls: AtomicUsize,
    }

    impl FakeAlpaca {
        fn new(
            responses: Vec<Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>>,
        ) -> Self {
            Self {
                asset_responses: Mutex::new(responses.into()),
                calls: AtomicUsize::new(0),
            }
        }

        fn call_count(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl AlpacaMarketClient for FakeAlpaca {
        fn fetch_assets(
            &self,
            _config: &crate::provider_settings::AlpacaRuntimeConfig,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<Instrument>, crate::providers::alpaca::AlpacaApiError>,
        > {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let next = self
                .asset_responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| {
                    Err(crate::providers::alpaca::AlpacaApiError::ProviderFailure(
                        "no mock response".to_string(),
                    ))
                });
            Box::pin(async move { next })
        }

        fn fetch_bars(
            &self,
            _config: &crate::provider_settings::AlpacaRuntimeConfig,
            _symbol: String,
            _timeframe: Timeframe,
            _since: Option<i64>,
        ) -> crate::providers::alpaca::BoxFuture<
            '_,
            Result<Vec<crate::market::Candle>, crate::providers::alpaca::AlpacaApiError>,
        > {
            Box::pin(async { Ok(Vec::new()) })
        }
    }

    struct AlwaysValidAlpaca;

    impl crate::provider_settings::AlpacaCredentialValidator for AlwaysValidAlpaca {
        fn validate(
            &self,
            _config: &crate::provider_settings::AlpacaRuntimeConfig,
        ) -> crate::provider_settings::validator::BoxFuture<
            '_,
            Result<(), crate::provider_settings::AlpacaValidationError>,
        > {
            Box::pin(async { Ok(()) })
        }
    }

    fn stock(exchange: &str, symbol: &str, name: &str) -> Instrument {
        Instrument {
            id: format!("{exchange}:{symbol}"),
            provider: DataProvider::Alpaca,
            asset_class: AssetClass::UsEquity,
            exchange: exchange.to_string(),
            symbol: symbol.to_string(),
            display_name: name.to_string(),
            base: None,
            quote: None,
            wire_symbol: symbol.to_string(),
            price_decimals: 2,
            volume_decimals: 0,
        }
    }

    #[tokio::test]
    async fn syncs_alpaca_stocks_alongside_kraken_and_refreshes_on_credential_change() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));

        let kraken = Arc::new(FakeKraken::new(vec![Ok(vec![pair(
            "BTC/USD", "BTC", "USD", 1,
        )])]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![
                stock("NASDAQ", "AAPL", "Apple Inc."),
                stock("NYSE", "BRK.B", "Berkshire Hathaway"),
            ]),
            Ok(vec![
                stock("NASDAQ", "AAPL", "Apple Inc."),
                stock("ARCA", "SPY", "SPDR S&P 500 ETF Trust"),
            ]),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));

        let clock_ref = Arc::clone(&clock);
        let service = InstrumentService::with_providers_and_clock(
            db,
            kraken.clone(),
            alpaca.clone(),
            provider_settings.clone(),
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        );

        // Before Alpaca is configured, only Kraken is returned and alpaca is unavailable
        let unconfigured = service.list_instruments(None).await.unwrap();
        assert_eq!(unconfigured.instruments.len(), 1);
        assert!(!unconfigured.providers.as_ref().unwrap()["alpaca"].available);
        assert_eq!(alpaca.call_count(), 0);

        // Configure Alpaca credentials
        provider_settings
            .apply_configuration(crate::provider_settings::ProviderConfigurationInput {
                credentials: Some(crate::provider_settings::AlpacaCredentialsInput {
                    key_id: "PK_1".to_string(),
                    secret_key: "SK_1".to_string(),
                }),
                feed: "delayed_sip".to_string(),
                paper: true,
            })
            .await
            .unwrap();

        let configured = service.list_instruments(None).await.unwrap();
        assert_eq!(alpaca.call_count(), 1);
        assert!(configured.providers.as_ref().unwrap()["alpaca"].available);
        assert_eq!(
            configured
                .instruments
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            vec!["KRAKEN:BTC/USD", "NASDAQ:AAPL", "NYSE:BRK.B"]
        );

        // Search by company name hits cache without refetching
        let apple = service.list_instruments(Some("apple")).await.unwrap();
        assert_eq!(alpaca.call_count(), 1);
        assert_eq!(apple.instruments.len(), 1);
        assert_eq!(apple.instruments[0].id, "NASDAQ:AAPL");

        // Changing account mode (paper -> live) clears Alpaca catalog and triggers refresh while keeping Kraken intact
        provider_settings
            .apply_configuration(crate::provider_settings::ProviderConfigurationInput {
                credentials: None,
                feed: "delayed_sip".to_string(),
                paper: false,
            })
            .await
            .unwrap();

        let refreshed = service.list_instruments(None).await.unwrap();
        assert_eq!(kraken.call_count(), 1);
        assert_eq!(alpaca.call_count(), 2);
        assert_eq!(
            refreshed
                .instruments
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            vec!["KRAKEN:BTC/USD", "ARCA:SPY", "NASDAQ:AAPL"]
        );
    }

    #[tokio::test]
    async fn preserves_kraken_and_falls_back_to_stale_alpaca_cache_on_upstream_error() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let clock = Arc::new(AtomicI64::new(1_700_000_000_000));

        let kraken = Arc::new(FakeKraken::new(vec![
            Ok(vec![pair("BTC/USD", "BTC", "USD", 1)]),
            Ok(vec![pair("BTC/USD", "BTC", "USD", 1)]),
        ]));
        let alpaca = Arc::new(FakeAlpaca::new(vec![
            Ok(vec![stock("NASDAQ", "AAPL", "Apple Inc.")]),
            Err(crate::providers::alpaca::AlpacaApiError::RateLimited {
                endpoint: "assets".to_string(),
            }),
        ]));
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlwaysValidAlpaca));
        provider_settings
            .apply_configuration(crate::provider_settings::ProviderConfigurationInput {
                credentials: Some(crate::provider_settings::AlpacaCredentialsInput {
                    key_id: "PK_1".to_string(),
                    secret_key: "SK_1".to_string(),
                }),
                feed: "delayed_sip".to_string(),
                paper: true,
            })
            .await
            .unwrap();

        let clock_ref = Arc::clone(&clock);
        let service = InstrumentService::with_providers_and_clock(
            db,
            kraken,
            alpaca,
            provider_settings,
            Arc::new(move || clock_ref.load(Ordering::SeqCst)),
        );

        let seeded = service.list_instruments(None).await.unwrap();
        assert!(!seeded.stale);
        assert_eq!(seeded.instruments.len(), 2);

        clock.fetch_add(INSTRUMENT_CATALOG_TTL_MS, Ordering::SeqCst);
        let fallback = service.list_instruments(None).await.unwrap();
        assert!(fallback.stale);
        assert!(fallback.error.as_deref().unwrap().contains("429"));
        assert_eq!(fallback.instruments.len(), 2);
    }
}
