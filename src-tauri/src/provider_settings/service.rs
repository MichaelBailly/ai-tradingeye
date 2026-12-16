use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{OptionalExtension, params};
use tokio::sync::{Mutex, watch};

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::now_millis;
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::provider_settings::model::{
    ALPACA_PROVIDER_KEY, AlpacaFeed, AlpacaProviderConfiguration, AlpacaRuntimeConfig,
    ProviderConfigChangeKind, ProviderConfiguration, ProviderConfigurationInput,
    ProviderInvalidationEvent, TestProviderConfigurationResult, validate_feed,
    validate_replacement_credentials,
};
use crate::provider_settings::validator::AlpacaCredentialValidator;

#[derive(Clone)]
struct StoredAlpacaRow {
    key_id: Option<String>,
    secret_key: Option<String>,
    feed: AlpacaFeed,
    paper: bool,
}

impl Default for StoredAlpacaRow {
    fn default() -> Self {
        Self {
            key_id: None,
            secret_key: None,
            feed: AlpacaFeed::DelayedSip,
            paper: true,
        }
    }
}

impl StoredAlpacaRow {
    fn complete_credentials(&self) -> Option<(String, String)> {
        let key_id = self
            .key_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())?;
        let secret_key = self
            .secret_key
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())?;
        Some((key_id.to_string(), secret_key.to_string()))
    }

    fn to_public_config(&self) -> AlpacaProviderConfiguration {
        AlpacaProviderConfiguration {
            configured: self.complete_credentials().is_some(),
            feed: self.feed,
            paper: self.paper,
        }
    }

    fn to_runtime_config(&self) -> Option<AlpacaRuntimeConfig> {
        let (key_id, secret_key) = self.complete_credentials()?;
        Some(AlpacaRuntimeConfig {
            key_id,
            secret_key,
            feed: self.feed,
            paper: self.paper,
        })
    }
}

pub type InvalidationHook = Arc<dyn Fn(&ProviderInvalidationEvent) + Send + Sync>;
pub type ActivationFuture = Pin<Box<dyn Future<Output = ()> + Send>>;
pub type ActivationHook = Arc<
    dyn Fn(ProviderInvalidationEvent, Option<AlpacaRuntimeConfig>) -> ActivationFuture
        + Send
        + Sync,
>;

#[derive(Clone)]
pub struct ProviderSettingsService {
    db: DatabaseWorker,
    validator: Arc<dyn AlpacaCredentialValidator>,
    now: Arc<dyn Fn() -> i64 + Send + Sync>,
    mutation_lock: Arc<Mutex<()>>,
    latest_attempt: Arc<AtomicU64>,
    generation: Arc<AtomicU64>,
    invalidation_tx: Arc<watch::Sender<ProviderInvalidationEvent>>,
    invalidation_hooks: Arc<std::sync::Mutex<Vec<InvalidationHook>>>,
    activation_hooks: Arc<std::sync::Mutex<Vec<ActivationHook>>>,
}

impl fmt::Debug for ProviderSettingsService {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderSettingsService")
            .field("generation", &self.current_generation())
            .finish_non_exhaustive()
    }
}

impl ProviderSettingsService {
    pub fn new(db: DatabaseWorker, validator: Arc<dyn AlpacaCredentialValidator>) -> Self {
        Self::with_clock(db, validator, Arc::new(now_millis))
    }

    pub fn with_clock(
        db: DatabaseWorker,
        validator: Arc<dyn AlpacaCredentialValidator>,
        now: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        let initial_event = ProviderInvalidationEvent {
            generation: 0,
            kind: ProviderConfigChangeKind::Initial,
            alpaca: AlpacaProviderConfiguration::default(),
        };
        let (tx, _rx) = watch::channel(initial_event);

        Self {
            db,
            validator,
            now,
            mutation_lock: Arc::new(Mutex::new(())),
            latest_attempt: Arc::new(AtomicU64::new(0)),
            generation: Arc::new(AtomicU64::new(0)),
            invalidation_tx: Arc::new(tx),
            invalidation_hooks: Arc::new(std::sync::Mutex::new(Vec::new())),
            activation_hooks: Arc::new(std::sync::Mutex::new(Vec::new())),
        }
    }

    /// Monotonically increasing configuration generation, incremented on each committed apply/clear.
    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Subscribes to provider configuration invalidation events for history/live consumers.
    pub fn subscribe_invalidation(&self) -> watch::Receiver<ProviderInvalidationEvent> {
        self.invalidation_tx.subscribe()
    }

    /// Registers a synchronous invalidation callback invoked immediately after a committed change.
    pub fn register_invalidation_hook(&self, hook: InvalidationHook) {
        let mut guard = self
            .invalidation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.push(hook);
    }

    /// Registers an async activation hook awaited inside the serialized mutation lock after commit
    /// and before `apply_configuration` / `clear_credentials` resolves.
    pub fn register_activation_hook(&self, hook: ActivationHook) {
        let mut guard = self
            .activation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.push(hook);
    }

    async fn run_activation_hooks(
        &self,
        event: &ProviderInvalidationEvent,
        runtime_config: &Option<AlpacaRuntimeConfig>,
    ) {
        let hooks = self
            .activation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        for hook in hooks {
            hook(event.clone(), runtime_config.clone()).await;
        }
    }

    fn emit_invalidation(&self, event: ProviderInvalidationEvent) {
        let _ = self.invalidation_tx.send(event.clone());
        let hooks = self
            .invalidation_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        for hook in hooks {
            hook(&event);
        }
    }

    async fn read_stored_row(&self) -> Result<StoredAlpacaRow, PersistenceError> {
        self.db
            .execute(|conn| {
                let row = conn
                    .query_row(
                        "SELECT key_id, secret_key, feed, paper
                         FROM provider_settings
                         WHERE provider = ?1",
                        params![ALPACA_PROVIDER_KEY],
                        |row| {
                            let key_id: Option<String> = row.get(0)?;
                            let secret_key: Option<String> = row.get(1)?;
                            let feed_raw: String = row.get(2)?;
                            let paper_int: i64 = row.get(3)?;
                            Ok(StoredAlpacaRow {
                                key_id,
                                secret_key,
                                feed: AlpacaFeed::parse(&feed_raw).unwrap_or_default(),
                                paper: paper_int != 0,
                            })
                        },
                    )
                    .optional()
                    .map_err(|_| PersistenceError::QueryFailed)?;

                Ok(row.unwrap_or_default())
            })
            .await
    }

    pub async fn get_configuration(&self) -> Result<ProviderConfiguration, IpcError> {
        let stored = self.read_stored_row().await?;
        Ok(ProviderConfiguration {
            alpaca: stored.to_public_config(),
        })
    }

    /// Internal Rust-only accessor for active Alpaca credentials. Never exposed via IPC.
    pub async fn active_alpaca_config(&self) -> Result<Option<AlpacaRuntimeConfig>, IpcError> {
        let stored = self.read_stored_row().await?;
        Ok(stored.to_runtime_config())
    }

    /// Atomically reads a consistent `(generation, config)` snapshot so callers cannot observe
    /// a generation from before a commit paired with a config written after it.
    pub async fn active_alpaca_config_with_generation(
        &self,
    ) -> Result<(u64, Option<AlpacaRuntimeConfig>), IpcError> {
        loop {
            let gen_before = self.current_generation();
            let stored = self.read_stored_row().await?;
            let gen_after = self.current_generation();
            if gen_before == gen_after {
                return Ok((gen_before, stored.to_runtime_config()));
            }
        }
    }

    async fn resolve_candidate_config(
        &self,
        input: &ProviderConfigurationInput,
    ) -> Result<AlpacaRuntimeConfig, IpcError> {
        let feed = validate_feed(&input.feed)?;
        let (key_id, secret_key) = match &input.credentials {
            Some(creds) => validate_replacement_credentials(creds)?,
            None => {
                let stored = self.read_stored_row().await?;
                stored.complete_credentials().ok_or_else(|| {
                    IpcError::new(
                        IpcErrorCode::InvalidInput,
                        "Alpaca API key ID and secret key are required.",
                    )
                })?
            }
        };

        Ok(AlpacaRuntimeConfig {
            key_id,
            secret_key,
            feed,
            paper: input.paper,
        })
    }

    /// Validates draft credentials and feed access without mutating persisted state or generation.
    pub async fn test_configuration(
        &self,
        input: ProviderConfigurationInput,
    ) -> Result<TestProviderConfigurationResult, IpcError> {
        let candidate = self.resolve_candidate_config(&input).await?;
        self.validator.validate(&candidate).await?;
        Ok(TestProviderConfigurationResult { valid: true })
    }

    /// Validates, persists (with transactional feed-cache invalidation), and activates Alpaca config.
    /// Serialized and generation-guarded so obsolete validations cannot overwrite newer operations.
    pub async fn apply_configuration(
        &self,
        input: ProviderConfigurationInput,
    ) -> Result<ProviderConfiguration, IpcError> {
        let candidate = self.resolve_candidate_config(&input).await?;
        let attempt_id = self.latest_attempt.fetch_add(1, Ordering::SeqCst) + 1;

        // Validate against Alpaca outside the mutation lock so newer apply/clear operations are not blocked.
        self.validator.validate(&candidate).await?;

        let _guard = self.mutation_lock.lock().await;
        if self.latest_attempt.load(Ordering::SeqCst) != attempt_id {
            return Err(IpcError::new(
                IpcErrorCode::InvalidInput,
                "A newer provider configuration change superseded this request.",
            ));
        }

        let previous = self.read_stored_row().await?;
        let previous_creds = previous.complete_credentials();
        let feed_changed = previous.feed != candidate.feed;
        let credentials_or_account_changed = previous_creds
            .as_ref()
            .is_none_or(|(k, s)| k != &candidate.key_id || s != &candidate.secret_key)
            || previous.paper != candidate.paper;

        let updated_at = (self.now)();
        let key_id = candidate.key_id.clone();
        let secret_key = candidate.secret_key.clone();
        let feed_str = candidate.feed.as_str().to_string();
        let paper_int: i64 = if candidate.paper { 1 } else { 0 };

        let generation_counter = Arc::clone(&self.generation);
        let next_generation = self
            .db
            .transaction(move |tx| {
                tx.execute(
                    "INSERT INTO provider_settings (provider, key_id, secret_key, feed, paper, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(provider) DO UPDATE SET
                         key_id = excluded.key_id,
                         secret_key = excluded.secret_key,
                         feed = excluded.feed,
                         paper = excluded.paper,
                         updated_at = excluded.updated_at",
                    params![
                        ALPACA_PROVIDER_KEY,
                        key_id,
                        secret_key,
                        feed_str,
                        paper_int,
                        updated_at
                    ],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;

                if feed_changed {
                    tx.execute(
                        "DELETE FROM candles WHERE instrument NOT LIKE 'KRAKEN:%'",
                        [],
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                if credentials_or_account_changed {
                    tx.execute(
                        "DELETE FROM instruments WHERE provider = ?1",
                        params![ALPACA_PROVIDER_KEY],
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                }

                // Increment generation on the DatabaseWorker thread before releasing the worker
                // so any queued Candle/Instrument persistence closure immediately sees the new generation.
                let next_gen = generation_counter.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(next_gen)
            })
            .await?;

        let public_alpaca = AlpacaProviderConfiguration {
            configured: true,
            feed: candidate.feed,
            paper: candidate.paper,
        };
        let event = ProviderInvalidationEvent {
            generation: next_generation,
            kind: ProviderConfigChangeKind::Applied {
                feed_changed,
                credentials_or_account_changed,
            },
            alpaca: public_alpaca.clone(),
        };

        self.emit_invalidation(event.clone());
        self.run_activation_hooks(&event, &Some(candidate)).await;

        Ok(ProviderConfiguration {
            alpaca: public_alpaca,
        })
    }

    /// Clears saved Alpaca credentials while retaining feed/account settings, cached Candles, and Drawings.
    pub async fn clear_credentials(&self) -> Result<ProviderConfiguration, IpcError> {
        let attempt_id = self.latest_attempt.fetch_add(1, Ordering::SeqCst) + 1;
        let _guard = self.mutation_lock.lock().await;
        if self.latest_attempt.load(Ordering::SeqCst) != attempt_id {
            return Err(IpcError::new(
                IpcErrorCode::InvalidInput,
                "A newer provider configuration change superseded this request.",
            ));
        }

        let previous = self.read_stored_row().await?;
        let feed = previous.feed;
        let paper = previous.paper;
        let feed_str = feed.as_str().to_string();
        let paper_int: i64 = if paper { 1 } else { 0 };
        let updated_at = (self.now)();

        let generation_counter = Arc::clone(&self.generation);
        let next_generation = self
            .db
            .transaction(move |tx| {
                tx.execute(
                    "INSERT INTO provider_settings (provider, key_id, secret_key, feed, paper, updated_at)
                     VALUES (?1, NULL, NULL, ?2, ?3, ?4)
                     ON CONFLICT(provider) DO UPDATE SET
                         key_id = NULL,
                         secret_key = NULL,
                         feed = excluded.feed,
                         paper = excluded.paper,
                         updated_at = excluded.updated_at",
                    params![ALPACA_PROVIDER_KEY, feed_str, paper_int, updated_at],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;
                let next_gen = generation_counter.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(next_gen)
            })
            .await?;

        let public_alpaca = AlpacaProviderConfiguration {
            configured: false,
            feed,
            paper,
        };
        let event = ProviderInvalidationEvent {
            generation: next_generation,
            kind: ProviderConfigChangeKind::Cleared,
            alpaca: public_alpaca.clone(),
        };

        self.emit_invalidation(event.clone());
        self.run_activation_hooks(&event, &None).await;

        Ok(ProviderConfiguration {
            alpaca: public_alpaca,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    use tempfile::tempdir;
    use tokio::sync::{Notify, oneshot};

    use super::*;
    use crate::provider_settings::model::AlpacaCredentialsInput;
    use crate::provider_settings::validator::{AlpacaValidationError, BoxFuture};

    struct ControlledValidator {
        outcome: std::sync::Mutex<Result<(), AlpacaValidationError>>,
        calls: AtomicUsize,
    }

    impl ControlledValidator {
        fn succeeding() -> Self {
            Self {
                outcome: std::sync::Mutex::new(Ok(())),
                calls: AtomicUsize::new(0),
            }
        }

        fn failing(err: AlpacaValidationError) -> Self {
            Self {
                outcome: std::sync::Mutex::new(Err(err)),
                calls: AtomicUsize::new(0),
            }
        }

        fn set_outcome(&self, outcome: Result<(), AlpacaValidationError>) {
            *self.outcome.lock().unwrap() = outcome;
        }

        fn call_count(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl AlpacaCredentialValidator for ControlledValidator {
        fn validate(
            &self,
            _config: &AlpacaRuntimeConfig,
        ) -> BoxFuture<'_, Result<(), AlpacaValidationError>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let outcome = self.outcome.lock().unwrap().clone();
            Box::pin(async move { outcome })
        }
    }

    struct BlockingFirstValidator {
        first_started: Arc<Notify>,
        release_first: Arc<tokio::sync::Mutex<Option<oneshot::Receiver<()>>>>,
        calls: AtomicUsize,
    }

    impl AlpacaCredentialValidator for BlockingFirstValidator {
        fn validate(
            &self,
            _config: &AlpacaRuntimeConfig,
        ) -> BoxFuture<'_, Result<(), AlpacaValidationError>> {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            let first_started = Arc::clone(&self.first_started);
            let release_first = Arc::clone(&self.release_first);
            Box::pin(async move {
                if call == 0 {
                    first_started.notify_one();
                    let rx = release_first.lock().await.take();
                    if let Some(rx) = rx {
                        let _ = rx.await;
                    }
                }
                Ok(())
            })
        }
    }

    fn creds(key: &str, secret: &str) -> Option<AlpacaCredentialsInput> {
        Some(AlpacaCredentialsInput {
            key_id: key.to_string(),
            secret_key: secret.to_string(),
        })
    }

    #[tokio::test]
    async fn returns_defaults_when_unconfigured_and_tests_draft_without_mutation() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let validator = Arc::new(ControlledValidator::succeeding());
        let service = ProviderSettingsService::new(db, validator.clone());

        let initial = service.get_configuration().await.unwrap();
        assert_eq!(initial, ProviderConfiguration::default());
        assert_eq!(service.current_generation(), 0);

        let tested = service
            .test_configuration(ProviderConfigurationInput {
                credentials: creds("PK_DRAFT", "SK_DRAFT"),
                feed: "sip".to_string(),
                paper: false,
            })
            .await
            .unwrap();
        assert!(tested.valid);
        assert_eq!(validator.call_count(), 1);

        // State and generation must remain untouched after test_configuration
        assert_eq!(service.get_configuration().await.unwrap(), initial);
        assert_eq!(service.current_generation(), 0);
        assert!(service.active_alpaca_config().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn apply_persists_settings_allows_null_credential_edits_and_never_exposes_secrets() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let validator = Arc::new(ControlledValidator::succeeding());
        let service = ProviderSettingsService::new(db.clone(), validator);

        let applied = service
            .apply_configuration(ProviderConfigurationInput {
                credentials: creds("PK_LIVE_123", "SK_LIVE_SECRET"),
                feed: "delayed_sip".to_string(),
                paper: true,
            })
            .await
            .unwrap();
        assert!(applied.alpaca.configured);
        assert_eq!(applied.alpaca.feed, AlpacaFeed::DelayedSip);
        assert!(applied.alpaca.paper);
        assert_eq!(service.current_generation(), 1);

        let serialized = serde_json::to_string(&applied).unwrap();
        assert!(!serialized.contains("PK_LIVE_123"));
        assert!(!serialized.contains("SK_LIVE_SECRET"));

        // Re-apply with credentials: None to switch paper -> live while retaining saved keys
        let updated = service
            .apply_configuration(ProviderConfigurationInput {
                credentials: None,
                feed: "delayed_sip".to_string(),
                paper: false,
            })
            .await
            .unwrap();
        assert!(updated.alpaca.configured);
        assert!(!updated.alpaca.paper);
        assert_eq!(service.current_generation(), 2);

        // Reopen DB to verify restart persistence
        drop(service);
        let reopened =
            ProviderSettingsService::new(db, Arc::new(ControlledValidator::succeeding()));
        let loaded = reopened.get_configuration().await.unwrap();
        assert!(loaded.alpaca.configured);
        assert_eq!(loaded.alpaca.feed, AlpacaFeed::DelayedSip);
        assert!(!loaded.alpaca.paper);
    }

    #[tokio::test]
    async fn failed_validation_preserves_prior_working_configuration() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let validator = Arc::new(ControlledValidator::succeeding());
        let service = ProviderSettingsService::new(db, validator.clone());

        service
            .apply_configuration(ProviderConfigurationInput {
                credentials: creds("PK_GOOD", "SK_GOOD"),
                feed: "iex".to_string(),
                paper: true,
            })
            .await
            .unwrap();
        assert_eq!(service.current_generation(), 1);

        validator.set_outcome(Err(AlpacaValidationError::FeedAccessDenied {
            feed: AlpacaFeed::Sip,
        }));
        let err = service
            .apply_configuration(ProviderConfigurationInput {
                credentials: None,
                feed: "sip".to_string(),
                paper: false,
            })
            .await
            .unwrap_err();
        assert_eq!(err.code, IpcErrorCode::ProviderFeedAccessDenied);

        // Previous working configuration and generation remain intact
        let current = service.get_configuration().await.unwrap();
        assert!(current.alpaca.configured);
        assert_eq!(current.alpaca.feed, AlpacaFeed::Iex);
        assert!(current.alpaca.paper);
        assert_eq!(service.current_generation(), 1);
    }

    #[tokio::test]
    async fn feed_change_clears_alpaca_candles_while_preserving_kraken_candles_and_drawings() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service =
            ProviderSettingsService::new(db.clone(), Arc::new(ControlledValidator::succeeding()));

        service
            .apply_configuration(ProviderConfigurationInput {
                credentials: creds("PK_1", "SK_1"),
                feed: "delayed_sip".to_string(),
                paper: true,
            })
            .await
            .unwrap();

        // Seed Kraken candle, Alpaca candle, and a Drawing
        db.transaction(|tx| {
            tx.execute(
                "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume)
                 VALUES ('KRAKEN:BTC/USD', '1D', 1700000000, 100, 110, 90, 105, 10)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            tx.execute(
                "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume)
                 VALUES ('NASDAQ:AAPL', '1D', 1700000000, 180, 185, 179, 184, 1000)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            tx.execute(
                "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                 VALUES ('d-aapl', 'NASDAQ:AAPL', 'ray', '[]', '{}', 1000, 1000)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            Ok(())
        })
        .await
        .unwrap();

        let mut rx = service.subscribe_invalidation();

        // Switch feed delayed_sip -> iex
        service
            .apply_configuration(ProviderConfigurationInput {
                credentials: None,
                feed: "iex".to_string(),
                paper: true,
            })
            .await
            .unwrap();

        let event = rx.borrow_and_update().clone();
        assert_eq!(event.generation, 2);
        assert_eq!(
            event.kind,
            ProviderConfigChangeKind::Applied {
                feed_changed: true,
                credentials_or_account_changed: false,
            }
        );

        let (kraken_candles, alpaca_candles, drawings): (i64, i64, i64) = db
            .execute(|conn| {
                let k: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM candles WHERE instrument = 'KRAKEN:BTC/USD'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let a: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let d: i64 = conn
                    .query_row("SELECT COUNT(*) FROM drawings", [], |r| r.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((k, a, d))
            })
            .await
            .unwrap();

        assert_eq!(kraken_candles, 1);
        assert_eq!(alpaca_candles, 0);
        assert_eq!(drawings, 1);
    }

    #[tokio::test]
    async fn clear_credentials_retains_feed_account_cached_candles_and_drawings() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service =
            ProviderSettingsService::new(db.clone(), Arc::new(ControlledValidator::succeeding()));

        service
            .apply_configuration(ProviderConfigurationInput {
                credentials: creds("PK_CLEAR", "SK_CLEAR"),
                feed: "sip".to_string(),
                paper: false,
            })
            .await
            .unwrap();

        db.transaction(|tx| {
            tx.execute(
                "INSERT INTO candles (instrument, timeframe, open_time, open, high, low, close, volume)
                 VALUES ('NASDAQ:AAPL', '1D', 1700000000, 180, 185, 179, 184, 1000)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            tx.execute(
                "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                 VALUES ('d-keep', 'NASDAQ:AAPL', 'rectangle', '[]', '{}', 1000, 1000)",
                [],
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
            Ok(())
        })
        .await
        .unwrap();

        let cleared = service.clear_credentials().await.unwrap();
        assert!(!cleared.alpaca.configured);
        assert_eq!(cleared.alpaca.feed, AlpacaFeed::Sip);
        assert!(!cleared.alpaca.paper);
        assert!(service.active_alpaca_config().await.unwrap().is_none());

        let (alpaca_candles, drawings): (i64, i64) = db
            .execute(|conn| {
                let a: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM candles WHERE instrument = 'NASDAQ:AAPL'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;
                let d: i64 = conn
                    .query_row("SELECT COUNT(*) FROM drawings", [], |r| r.get(0))
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok((a, d))
            })
            .await
            .unwrap();
        assert_eq!(alpaca_candles, 1);
        assert_eq!(drawings, 1);
    }

    #[tokio::test]
    async fn obsolete_validation_cannot_overwrite_newer_apply_or_clear() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let first_started = Arc::new(Notify::new());
        let (release_tx, release_rx) = oneshot::channel();
        let validator = Arc::new(BlockingFirstValidator {
            first_started: Arc::clone(&first_started),
            release_first: Arc::new(tokio::sync::Mutex::new(Some(release_rx))),
            calls: AtomicUsize::new(0),
        });
        let service = ProviderSettingsService::new(db, validator);

        let service_first = service.clone();
        let first_task = tokio::spawn(async move {
            service_first
                .apply_configuration(ProviderConfigurationInput {
                    credentials: creds("PK_OLD", "SK_OLD"),
                    feed: "sip".to_string(),
                    paper: false,
                })
                .await
        });

        first_started.notified().await;

        // Second apply completes while first validation is still in flight
        let second = service
            .apply_configuration(ProviderConfigurationInput {
                credentials: creds("PK_NEW", "SK_NEW"),
                feed: "iex".to_string(),
                paper: true,
            })
            .await
            .unwrap();
        assert_eq!(second.alpaca.feed, AlpacaFeed::Iex);
        assert!(second.alpaca.paper);

        // Release first validation — it must be rejected as superseded and not overwrite newer state
        let _ = release_tx.send(());
        let first_result = first_task.await.unwrap();
        assert!(first_result.is_err());

        let active = service.active_alpaca_config().await.unwrap().unwrap();
        assert_eq!(active.key_id, "PK_NEW");
        assert_eq!(active.feed, AlpacaFeed::Iex);
        assert!(active.paper);
    }

    #[tokio::test]
    async fn rejects_null_credentials_when_none_are_saved() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = ProviderSettingsService::new(
            db,
            Arc::new(ControlledValidator::failing(
                AlpacaValidationError::AuthenticationFailed,
            )),
        );

        let err = service
            .test_configuration(ProviderConfigurationInput {
                credentials: None,
                feed: "delayed_sip".to_string(),
                paper: true,
            })
            .await
            .unwrap_err();
        assert_eq!(err.code, IpcErrorCode::InvalidInput);
    }

    #[tokio::test]
    async fn obsolete_validation_cannot_overwrite_newer_clear_and_awaits_activation_hooks_in_order()
    {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let first_started = Arc::new(Notify::new());
        let (release_tx, release_rx) = oneshot::channel();
        let validator = Arc::new(BlockingFirstValidator {
            first_started: Arc::clone(&first_started),
            release_first: Arc::new(tokio::sync::Mutex::new(Some(release_rx))),
            calls: AtomicUsize::new(0),
        });
        let service = ProviderSettingsService::new(db, validator);

        let observed_activations = Arc::new(std::sync::Mutex::new(Vec::<(u64, bool)>::new()));
        let observed_for_hook = Arc::clone(&observed_activations);
        service.register_activation_hook(Arc::new(move |event, runtime_cfg| {
            let observed = Arc::clone(&observed_for_hook);
            Box::pin(async move {
                tokio::task::yield_now().await;
                observed
                    .lock()
                    .unwrap()
                    .push((event.generation, runtime_cfg.is_some()));
            })
        }));

        let service_first = service.clone();
        let first_task = tokio::spawn(async move {
            service_first
                .apply_configuration(ProviderConfigurationInput {
                    credentials: creds("PK_STALE", "SK_STALE"),
                    feed: "sip".to_string(),
                    paper: false,
                })
                .await
        });

        first_started.notified().await;

        // Clear credentials while first validation is still in flight.
        let cleared = service.clear_credentials().await.unwrap();
        assert!(!cleared.alpaca.configured);
        assert_eq!(service.current_generation(), 1);
        assert_eq!(*observed_activations.lock().unwrap(), vec![(1, false)]);

        // Release obsolete validation -> must be rejected and NOT re-activate credentials.
        let _ = release_tx.send(());
        let first_err = first_task.await.unwrap().unwrap_err();
        assert_eq!(first_err.code, IpcErrorCode::InvalidInput);
        assert!(service.active_alpaca_config().await.unwrap().is_none());
        assert_eq!(*observed_activations.lock().unwrap(), vec![(1, false)]);

        // Consistent (generation, config) snapshot reflects cleared state at generation 1.
        let (snapshot_gen, snapshot_cfg) = service
            .active_alpaca_config_with_generation()
            .await
            .unwrap();
        assert_eq!(snapshot_gen, 1);
        assert!(snapshot_cfg.is_none());
    }
}
