use std::collections::BTreeMap;
use std::sync::Arc;

use rusqlite::params;

use crate::ipc::IpcError;
use crate::market::{
    AssetClass, DataProvider, Instrument, InstrumentsResponse, ProviderAvailability,
    filter_and_rank_instruments, now_millis, rank_instruments,
};
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::providers::kraken::KrakenMarketClient;

pub const INSTRUMENT_CATALOG_TTL_MS: i64 = 24 * 60 * 60 * 1_000;
pub const ALPACA_UNCONFIGURED_REASON: &str = "Configure Alpaca in settings to enable US Stocks";

#[derive(Clone)]
pub struct InstrumentService {
    db: DatabaseWorker,
    kraken: Arc<dyn KrakenMarketClient>,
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
        Self { db, kraken, now }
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

    fn provider_metadata() -> BTreeMap<String, ProviderAvailability> {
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
            ProviderAvailability {
                available: false,
                reason: Some(ALPACA_UNCONFIGURED_REASON.to_string()),
            },
        );
        providers
    }

    pub async fn list_instruments(
        &self,
        query: Option<&str>,
    ) -> Result<InstrumentsResponse, IpcError> {
        let (cached, cached_synced_at) = self.read_cached_by_provider(DataProvider::Kraken).await?;
        let current_time = (self.now)();

        let (all_instruments, stale, synced_at, error) = if !cached.is_empty()
            && cached_synced_at
                .is_some_and(|ts| current_time.saturating_sub(ts) < INSTRUMENT_CATALOG_TTL_MS)
        {
            (cached, false, cached_synced_at, None)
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
                    (fresh, false, Some(synced_at), None)
                }
                Err(err) => {
                    if !cached.is_empty() {
                        (cached, true, cached_synced_at, Some(err.message))
                    } else {
                        return Err(IpcError::from(err));
                    }
                }
            }
        };

        let instruments = match query.map(str::trim).filter(|q| !q.is_empty()) {
            Some(q) => filter_and_rank_instruments(&all_instruments, q),
            None => rank_instruments(&all_instruments),
        };

        Ok(InstrumentsResponse {
            instruments,
            stale,
            synced_at,
            providers: Some(Self::provider_metadata()),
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
}
