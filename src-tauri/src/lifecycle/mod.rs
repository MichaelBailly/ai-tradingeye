pub mod shutdown;

pub use shutdown::{
    DEFAULT_SHUTDOWN_TIMEOUT, PrepareShutdownResult, ShutdownBlockReason, ShutdownCoordinator,
    TrackedWriteKind,
};

use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::thread;

use crate::candles::CandleService;
use crate::drawing_templates::DrawingTemplateService;
use crate::drawings::DrawingService;
use crate::instruments::InstrumentService;
use crate::ipc::{IpcError, StartupState};
use crate::live::LiveDeliveryManager;
use crate::persistence::DatabaseWorker;
use crate::preferences::PreferencesStore;
use crate::provider_settings::{
    AlpacaCredentialValidator, AlpacaHttpValidator, ProviderConfigChangeKind,
    ProviderSettingsService,
};
use crate::providers::alpaca::{AlpacaMarketClient, AlpacaRestClient};
use crate::providers::alpaca_live::AlpacaLiveHub;
use crate::providers::kraken::{KrakenMarketClient, KrakenRestClient};

#[derive(Debug)]
struct ReadyServices {
    db: DatabaseWorker,
    preferences: Arc<PreferencesStore>,
    instruments: InstrumentService,
    candles: CandleService,
    drawings: DrawingService,
    drawing_templates: DrawingTemplateService,
    provider_settings: ProviderSettingsService,
}

#[derive(Debug)]
enum StartupPhase {
    Initializing,
    Ready(Box<ReadyServices>),
    Failed(String),
}

#[derive(Clone)]
pub struct AppStartupConfig {
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub kraken_base_url: Option<String>,
    pub alpaca_base_url: Option<String>,
    pub alpaca_live: Option<(AlpacaLiveHub, tokio::runtime::Handle)>,
    pub live_manager: Option<Arc<LiveDeliveryManager>>,
}

impl AppStartupConfig {
    pub fn new(data_dir: PathBuf, config_dir: PathBuf) -> Self {
        Self {
            data_dir,
            config_dir,
            kraken_base_url: None,
            alpaca_base_url: None,
            alpaca_live: None,
            live_manager: None,
        }
    }
}

impl std::fmt::Debug for AppStartupConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppStartupConfig")
            .field("data_dir", &self.data_dir)
            .field("config_dir", &self.config_dir)
            .field("kraken_base_url", &self.kraken_base_url)
            .field("alpaca_base_url", &self.alpaca_base_url)
            .field("has_alpaca_live", &self.alpaca_live.is_some())
            .field("has_live_manager", &self.live_manager.is_some())
            .finish()
    }
}

#[derive(Debug)]
pub struct AppStartup {
    phase: RwLock<StartupPhase>,
    config: Option<AppStartupConfig>,
}

impl AppStartup {
    pub fn new_initializing() -> Self {
        Self {
            phase: RwLock::new(StartupPhase::Initializing),
            config: None,
        }
    }

    pub fn new_failed(sanitized_message: impl Into<String>) -> Self {
        Self {
            phase: RwLock::new(StartupPhase::Failed(sanitized_message.into())),
            config: None,
        }
    }

    /// Starts local storage initialization once in Rust composition on a background thread.
    /// Observing `get_startup_state` never restarts migrations.
    pub fn begin_initialization(data_dir: PathBuf, config_dir: PathBuf) -> Arc<Self> {
        Self::begin_initialization_with_config(AppStartupConfig::new(data_dir, config_dir))
    }

    pub fn begin_initialization_with_config(config: AppStartupConfig) -> Arc<Self> {
        let startup = Arc::new(Self {
            phase: RwLock::new(StartupPhase::Initializing),
            config: Some(config.clone()),
        });
        Self::spawn_initialization(Arc::clone(&startup), config);
        startup
    }

    fn spawn_initialization(handle: Arc<Self>, config: AppStartupConfig) {
        let AppStartupConfig {
            data_dir,
            config_dir,
            kraken_base_url,
            alpaca_base_url,
            alpaca_live,
            live_manager,
        } = config;
        let startup_for_err = Arc::clone(&handle);

        let spawn_result = thread::Builder::new()
            .name("tradingeye-startup".to_string())
            .spawn(move || {
                let preferences = Arc::new(PreferencesStore::new(config_dir));
                let kraken: Arc<dyn KrakenMarketClient> =
                    Arc::new(KrakenRestClient::new(kraken_base_url));
                let alpaca_validator: Arc<dyn AlpacaCredentialValidator> =
                    Arc::new(AlpacaHttpValidator::new(alpaca_base_url.clone()));
                let alpaca_market: Arc<dyn AlpacaMarketClient> =
                    Arc::new(AlpacaRestClient::new(alpaca_base_url));
                match DatabaseWorker::open(data_dir) {
                    Ok(db) => {
                        let provider_settings =
                            ProviderSettingsService::new(db.clone(), alpaca_validator);
                        let instruments = InstrumentService::with_providers(
                            db.clone(),
                            Arc::clone(&kraken),
                            Arc::clone(&alpaca_market),
                            provider_settings.clone(),
                        );
                        let candles = CandleService::with_providers(
                            db.clone(),
                            kraken,
                            alpaca_market,
                            provider_settings.clone(),
                        );
                        #[cfg(feature = "e2e")]
                        let candles = candles.with_archive_source(
                            std::env::var("TRADINGEYE_E2E_ARCHIVE_URL").unwrap_or_else(|_| {
                                format!(
                                    "{}/archive/discovery",
                                    std::env::var("TRADINGEYE_E2E_KRAKEN_URL")
                                        .unwrap_or_else(|_| "http://127.0.0.1:1".into())
                                )
                            }),
                        );

                        let candles_for_hook = candles.clone();
                        if let Some((hub, rt_handle)) = alpaca_live {
                            // Sync initial saved Alpaca config to the database-decoupled live hub,
                            // fenced by config_generation so it can never clobber a newer apply/clear.
                            let settings_init = provider_settings.clone();
                            let hub_init = hub.clone();
                            rt_handle.spawn(async move {
                                if let Ok((gen_id, cfg)) =
                                    settings_init.active_alpaca_config_with_generation().await
                                {
                                    hub_init.update_config_with_generation(cfg, gen_id);
                                }
                            });

                            // Synchronously invalidate Alpaca candle sync state and queued Alpaca live
                            // frames immediately on commit, then await confirmed AlpacaLiveHub activation
                            // inside the serialized mutation lock before IPC returns.
                            let live_manager_for_hook = live_manager.clone();
                            provider_settings.register_invalidation_hook(Arc::new(move |event| {
                                if matches!(
                                    event.kind,
                                    ProviderConfigChangeKind::Applied {
                                        feed_changed: true,
                                        ..
                                    } | ProviderConfigChangeKind::Cleared
                                ) {
                                    candles_for_hook.invalidate_alpaca_sync_state();
                                }
                                if let Some(live) = live_manager_for_hook.as_ref() {
                                    live.invalidate_alpaca_subscriptions();
                                }
                            }));

                            let hub_for_activation = hub.clone();
                            provider_settings.register_activation_hook(Arc::new(
                                move |event, runtime_cfg| {
                                    let hub = hub_for_activation.clone();
                                    Box::pin(async move {
                                        let _ = hub
                                            .update_config_confirmed(runtime_cfg, event.generation)
                                            .await;
                                    })
                                },
                            ));

                            // Coordinate historical replacement invalidation with live hub replay/aggregation.
                            candles.register_live_invalidation_hook(Arc::new(
                                move |instrument, timeframe, invalidation_gen| {
                                    let hub = hub.clone();
                                    Box::pin(async move {
                                        hub.invalidate_channel_confirmed(
                                            instrument,
                                            timeframe,
                                            invalidation_gen,
                                        )
                                        .await
                                        .map(|_| ())
                                    })
                                },
                            ));
                        } else {
                            provider_settings.register_invalidation_hook(Arc::new(move |event| {
                                if matches!(
                                    event.kind,
                                    ProviderConfigChangeKind::Applied {
                                        feed_changed: true,
                                        ..
                                    } | ProviderConfigChangeKind::Cleared
                                ) {
                                    candles_for_hook.invalidate_alpaca_sync_state();
                                }
                            }));
                        }
                        handle.mark_ready_with_all_services(
                            db,
                            preferences,
                            instruments,
                            candles,
                            provider_settings,
                        );
                    }
                    Err(err) => handle.mark_failed(err.sanitized_message()),
                }
            });

        if spawn_result.is_err() {
            startup_for_err.mark_failed("Local storage initialization could not be started.");
        }
    }

    /// Restarts local storage initialization only when the current phase is `Failed`.
    /// Returns the current state unchanged when already `Ready` or `Initializing`.
    pub fn retry_initialization(self: &Arc<Self>) -> Result<StartupState, IpcError> {
        let config_to_spawn = {
            let mut guard = self
                .phase
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match &*guard {
                StartupPhase::Ready(_) => return Ok(StartupState::Ready),
                StartupPhase::Initializing => return Ok(StartupState::Initializing),
                StartupPhase::Failed(message) => {
                    let Some(config) = self.config.clone() else {
                        return Err(IpcError::storage_failure(message.clone()));
                    };
                    *guard = StartupPhase::Initializing;
                    config
                }
            }
        };

        Self::spawn_initialization(Arc::clone(self), config_to_spawn);
        self.observe()
    }

    pub fn mark_ready(&self, db: DatabaseWorker, preferences: Arc<PreferencesStore>) {
        let kraken: Arc<dyn KrakenMarketClient> = Arc::new(KrakenRestClient::new(None));
        let instruments = InstrumentService::new(db.clone(), Arc::clone(&kraken));
        let candles = CandleService::new(db.clone(), kraken);
        self.mark_ready_with_services(db, preferences, instruments, candles);
    }

    pub fn mark_ready_with_services(
        &self,
        db: DatabaseWorker,
        preferences: Arc<PreferencesStore>,
        instruments: InstrumentService,
        candles: CandleService,
    ) {
        let provider_settings =
            ProviderSettingsService::new(db.clone(), Arc::new(AlpacaHttpValidator::new(None)));
        self.mark_ready_with_all_services(db, preferences, instruments, candles, provider_settings);
    }

    pub fn mark_ready_with_all_services(
        &self,
        db: DatabaseWorker,
        preferences: Arc<PreferencesStore>,
        instruments: InstrumentService,
        candles: CandleService,
        provider_settings: ProviderSettingsService,
    ) {
        let drawings = DrawingService::new(db.clone());
        let drawing_templates = DrawingTemplateService::new(db.clone());
        let mut guard = self
            .phase
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = StartupPhase::Ready(Box::new(ReadyServices {
            db,
            preferences,
            instruments,
            candles,
            drawings,
            drawing_templates,
            provider_settings,
        }));
    }

    pub fn mark_failed(&self, sanitized_message: impl Into<String>) {
        let mut guard = self
            .phase
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = StartupPhase::Failed(sanitized_message.into());
    }

    pub fn observe(&self) -> Result<StartupState, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Initializing => Ok(StartupState::Initializing),
            StartupPhase::Ready(_) => Ok(StartupState::Ready),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_db(&self) -> Result<DatabaseWorker, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.db.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_preferences(&self) -> Result<Arc<PreferencesStore>, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(Arc::clone(&ready.preferences)),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_instruments(&self) -> Result<InstrumentService, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.instruments.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_candles(&self) -> Result<CandleService, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.candles.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_drawings(&self) -> Result<DrawingService, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.drawings.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_drawing_templates(&self) -> Result<DrawingTemplateService, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.drawing_templates.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }

    pub fn require_provider_settings(&self) -> Result<ProviderSettingsService, IpcError> {
        let guard = self
            .phase
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &*guard {
            StartupPhase::Ready(ready) => Ok(ready.provider_settings.clone()),
            StartupPhase::Initializing => Err(IpcError::storage_failure(
                "Local storage is still initializing.",
            )),
            StartupPhase::Failed(message) => Err(IpcError::storage_failure(message.clone())),
        }
    }
}

#[cfg(feature = "e2e")]
pub mod e2e_overrides {
    use std::path::PathBuf;

    #[derive(Debug, Clone, Default, PartialEq, Eq)]
    pub struct E2eOverrides {
        pub data_dir: Option<PathBuf>,
        pub config_dir: Option<PathBuf>,
        pub kraken_base_url: Option<String>,
        pub kraken_ws_url: Option<String>,
        pub alpaca_base_url: Option<String>,
        pub alpaca_ws_url: Option<String>,
    }

    impl E2eOverrides {
        pub fn from_env() -> Self {
            Self::from_lookup(|key| std::env::var(key).ok())
        }

        pub fn from_lookup<F>(lookup: F) -> Self
        where
            F: Fn(&str) -> Option<String>,
        {
            let non_empty = |key: &str| {
                lookup(key)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            };
            Self {
                data_dir: non_empty("TRADINGEYE_E2E_DATA_DIR").map(PathBuf::from),
                config_dir: non_empty("TRADINGEYE_E2E_CONFIG_DIR").map(PathBuf::from),
                kraken_base_url: non_empty("TRADINGEYE_E2E_KRAKEN_URL"),
                kraken_ws_url: non_empty("TRADINGEYE_E2E_KRAKEN_WS_URL"),
                alpaca_base_url: non_empty("TRADINGEYE_E2E_ALPACA_URL"),
                alpaca_ws_url: non_empty("TRADINGEYE_E2E_ALPACA_WS_URL"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, Instant};

    use tempfile::tempdir;

    use super::*;
    use crate::ipc::IpcErrorCode;
    use crate::persistence::DB_FILENAME;

    fn wait_until_settled(startup: &AppStartup) -> Result<StartupState, IpcError> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match startup.observe() {
                Ok(StartupState::Initializing) if Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(10));
                }
                other => return other,
            }
        }
    }

    #[test]
    fn startup_gates_database_and_preferences_until_ready() {
        let startup = AppStartup::new_initializing();
        assert_eq!(startup.observe(), Ok(StartupState::Initializing));
        assert_eq!(
            startup.require_db().unwrap_err().code,
            IpcErrorCode::StorageFailure
        );
        assert_eq!(
            startup.require_preferences().unwrap_err().code,
            IpcErrorCode::StorageFailure
        );

        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path().join("data")).unwrap();
        let prefs = Arc::new(PreferencesStore::new(dir.path().join("config")));

        startup.mark_ready(db, prefs);
        assert_eq!(startup.observe(), Ok(StartupState::Ready));
        assert!(startup.require_db().is_ok());
        assert!(startup.require_preferences().is_ok());
    }

    #[test]
    fn begin_initialization_completes_migrations_and_reaches_ready() {
        let dir = tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let config_dir = dir.path().join("config");

        let startup = AppStartup::begin_initialization(data_dir.clone(), config_dir);
        assert_eq!(wait_until_settled(&startup), Ok(StartupState::Ready));
        assert!(data_dir.join(DB_FILENAME).is_file());
    }

    #[test]
    fn begin_initialization_reports_storage_failure_and_preserves_corrupt_file() {
        let dir = tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&data_dir).unwrap();

        let db_path = data_dir.join(DB_FILENAME);
        let original = b"corrupt-db-bytes".to_vec();
        fs::write(&db_path, &original).unwrap();

        let startup = AppStartup::begin_initialization(data_dir, config_dir);
        let err = wait_until_settled(&startup).unwrap_err();
        assert_eq!(err.code, IpcErrorCode::StorageFailure);
        assert_eq!(fs::read(&db_path).unwrap(), original);
        assert!(startup.require_db().is_err());
    }

    #[test]
    fn startup_failure_reports_sanitized_storage_failure() {
        let startup = AppStartup::new_initializing();
        startup.mark_failed("Local storage could not be initialized.");

        assert_eq!(
            startup.observe(),
            Err(IpcError::new(
                IpcErrorCode::StorageFailure,
                "Local storage could not be initialized.",
            ))
        );
    }

    #[test]
    fn observe_stays_observational_while_retry_initialization_recovers_after_storage_fix() {
        let dir = tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let config_dir = dir.path().join("config");
        fs::create_dir_all(&data_dir).unwrap();

        let db_path = data_dir.join(DB_FILENAME);
        fs::write(&db_path, b"corrupt-db-bytes").unwrap();

        let startup = AppStartup::begin_initialization(data_dir.clone(), config_dir);
        let initial_err = wait_until_settled(&startup).unwrap_err();
        assert_eq!(initial_err.code, IpcErrorCode::StorageFailure);

        // Fix the underlying storage issue by removing the corrupt file.
        fs::remove_file(&db_path).unwrap();

        // Observing startup state must remain observational and not restart migrations on its own.
        assert_eq!(
            startup.observe().unwrap_err().code,
            IpcErrorCode::StorageFailure
        );
        assert!(!db_path.exists());

        // Explicit retry restarts initialization and transitions to Ready.
        let retry_state = startup.retry_initialization().unwrap();
        assert!(matches!(
            retry_state,
            StartupState::Initializing | StartupState::Ready
        ));
        assert_eq!(wait_until_settled(&startup), Ok(StartupState::Ready));
        assert!(db_path.is_file());
        assert!(startup.require_db().is_ok());

        // Retrying when already Ready returns Ready unchanged.
        assert_eq!(startup.retry_initialization(), Ok(StartupState::Ready));
    }

    #[test]
    fn retry_initialization_without_config_preserves_failure_and_noop_when_initializing() {
        let initializing = Arc::new(AppStartup::new_initializing());
        assert_eq!(
            initializing.retry_initialization(),
            Ok(StartupState::Initializing)
        );

        let failed = Arc::new(AppStartup::new_failed(
            "Local storage directories could not be resolved.",
        ));
        assert_eq!(
            failed.retry_initialization(),
            Err(IpcError::storage_failure(
                "Local storage directories could not be resolved."
            ))
        );
    }

    #[cfg(feature = "e2e")]
    #[test]
    fn e2e_overrides_parse_non_empty_environment_values() {
        let overrides = e2e_overrides::E2eOverrides::from_lookup(|key| match key {
            "TRADINGEYE_E2E_DATA_DIR" => Some(" /tmp/e2e-data ".to_string()),
            "TRADINGEYE_E2E_CONFIG_DIR" => Some("   ".to_string()),
            "TRADINGEYE_E2E_KRAKEN_URL" => Some("http://127.0.0.1:45555".to_string()),
            "TRADINGEYE_E2E_KRAKEN_WS_URL" => Some("ws://127.0.0.1:45555/kraken/ws".to_string()),
            "TRADINGEYE_E2E_ALPACA_WS_URL" => Some("ws://127.0.0.1:45555/alpaca/ws".to_string()),
            _ => None,
        });

        assert_eq!(
            overrides.data_dir,
            Some(std::path::PathBuf::from("/tmp/e2e-data"))
        );
        assert_eq!(overrides.config_dir, None);
        assert_eq!(
            overrides.kraken_base_url,
            Some("http://127.0.0.1:45555".to_string())
        );
        assert_eq!(
            overrides.kraken_ws_url,
            Some("ws://127.0.0.1:45555/kraken/ws".to_string())
        );
        assert_eq!(overrides.alpaca_base_url, None);
        assert_eq!(
            overrides.alpaca_ws_url,
            Some("ws://127.0.0.1:45555/alpaca/ws".to_string())
        );
    }
}
