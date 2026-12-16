use std::sync::RwLock;

use crate::ipc::{IpcError, StartupState};

#[derive(Debug, Clone, PartialEq, Eq)]
enum StartupPhase {
    Initializing,
    Ready,
    Failed(String),
}

#[derive(Debug)]
pub struct AppStartup {
    phase: RwLock<StartupPhase>,
}

impl AppStartup {
    pub fn new_initializing() -> Self {
        Self {
            phase: RwLock::new(StartupPhase::Initializing),
        }
    }

    pub fn new_ready() -> Self {
        Self {
            phase: RwLock::new(StartupPhase::Ready),
        }
    }

    pub fn mark_ready(&self) {
        let mut guard = self
            .phase
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = StartupPhase::Ready;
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
            StartupPhase::Ready => Ok(StartupState::Ready),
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
        pub alpaca_base_url: Option<String>,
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
                alpaca_base_url: non_empty("TRADINGEYE_E2E_ALPACA_URL"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::IpcErrorCode;

    #[test]
    fn startup_transitions_from_initializing_to_ready() {
        let startup = AppStartup::new_initializing();
        assert_eq!(startup.observe(), Ok(StartupState::Initializing));

        startup.mark_ready();
        assert_eq!(startup.observe(), Ok(StartupState::Ready));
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

    #[cfg(feature = "e2e")]
    #[test]
    fn e2e_overrides_parse_non_empty_environment_values() {
        let overrides = e2e_overrides::E2eOverrides::from_lookup(|key| match key {
            "TRADINGEYE_E2E_DATA_DIR" => Some(" /tmp/e2e-data ".to_string()),
            "TRADINGEYE_E2E_CONFIG_DIR" => Some("   ".to_string()),
            "TRADINGEYE_E2E_KRAKEN_URL" => Some("http://127.0.0.1:45555".to_string()),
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
        assert_eq!(overrides.alpaca_base_url, None);
    }
}
