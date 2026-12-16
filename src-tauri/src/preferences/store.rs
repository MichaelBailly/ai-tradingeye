use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use serde_json::Value;

use crate::ipc::IpcError;
use crate::preferences::model::{
    DesktopPreferences, LoadPreferencesResult, normalize_preferences_from_object,
    validate_submitted_preferences,
};

pub const PREFERENCES_FILENAME: &str = "preferences.json";
pub const CURRENT_PREFERENCES_VERSION: u64 = 1;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
struct PreferencesEnvelope<'a> {
    version: u64,
    preferences: &'a DesktopPreferences,
}

#[derive(Debug)]
pub struct PreferencesStore {
    config_dir: PathBuf,
    io_lock: Mutex<()>,
}

impl PreferencesStore {
    pub fn new(config_dir: impl Into<PathBuf>) -> Self {
        Self {
            config_dir: config_dir.into(),
            io_lock: Mutex::new(()),
        }
    }

    pub fn file_path(&self) -> PathBuf {
        self.config_dir.join(PREFERENCES_FILENAME)
    }

    /// Reads and validates the versioned JSON preferences file without modifying or overwriting
    /// unreadable, malformed, or unsupported files.
    pub fn load(&self) -> LoadPreferencesResult {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let path = self.file_path();
        if !path.exists() {
            return LoadPreferencesResult {
                preferences: DesktopPreferences::default(),
                warning: None,
            };
        }

        let raw = match fs::read_to_string(&path) {
            Ok(content) => content,
            Err(_) => {
                return LoadPreferencesResult {
                    preferences: DesktopPreferences::default(),
                    warning: Some(
                        "Saved preferences file could not be read. Using default settings; the existing file was preserved."
                            .to_string(),
                    ),
                };
            }
        };

        let parsed: Value = match serde_json::from_str(&raw) {
            Ok(value) => value,
            Err(_) => {
                return LoadPreferencesResult {
                    preferences: DesktopPreferences::default(),
                    warning: Some(
                        "Saved preferences file is malformed. Using default settings; the existing file was preserved."
                            .to_string(),
                    ),
                };
            }
        };

        let Some(root) = parsed.as_object() else {
            return LoadPreferencesResult {
                preferences: DesktopPreferences::default(),
                warning: Some(
                    "Saved preferences file is malformed. Using default settings; the existing file was preserved."
                        .to_string(),
                ),
            };
        };

        match root.get("version").and_then(Value::as_u64) {
            Some(CURRENT_PREFERENCES_VERSION) => {}
            Some(_) => {
                return LoadPreferencesResult {
                    preferences: DesktopPreferences::default(),
                    warning: Some(
                        "Saved preferences format version is not supported by this version of ai-tradingeye. Using default settings; the existing file was preserved."
                            .to_string(),
                    ),
                };
            }
            None => {
                return LoadPreferencesResult {
                    preferences: DesktopPreferences::default(),
                    warning: Some(
                        "Saved preferences file is missing a valid format version. Using default settings; the existing file was preserved."
                            .to_string(),
                    ),
                };
            }
        }

        let Some(prefs_obj) = root.get("preferences").and_then(Value::as_object) else {
            return LoadPreferencesResult {
                preferences: DesktopPreferences::default(),
                warning: Some(
                    "Saved preferences file is malformed. Using default settings; the existing file was preserved."
                        .to_string(),
                ),
            };
        };

        LoadPreferencesResult {
            preferences: normalize_preferences_from_object(prefs_obj),
            warning: None,
        }
    }

    /// Validates and atomically writes `preferences` under `config_dir` (write temp + sync + rename).
    pub fn save(&self, preferences: DesktopPreferences) -> Result<(), IpcError> {
        let validated = validate_submitted_preferences(preferences)?;

        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let envelope = PreferencesEnvelope {
            version: CURRENT_PREFERENCES_VERSION,
            preferences: &validated,
        };
        let payload = serde_json::to_vec_pretty(&envelope)
            .map_err(|_| IpcError::storage_failure("Preferences could not be serialized."))?;

        write_atomic(&self.config_dir, &self.file_path(), &payload)
            .map_err(|_| IpcError::storage_failure("Preferences could not be saved."))?;

        Ok(())
    }
}

fn write_atomic(dir: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if dir.exists() && !dir.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "config path is not a directory",
        ));
    }
    fs::create_dir_all(dir)?;

    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{PREFERENCES_FILENAME}.{}.{seq}.tmp", std::process::id());
    let tmp_path = dir.join(tmp_name);

    let write_result = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        replace_file(&tmp_path, target)?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }

    write_result
}

#[cfg(not(windows))]
fn replace_file(tmp_path: &Path, target: &Path) -> std::io::Result<()> {
    fs::rename(tmp_path, target)
}

#[cfg(windows)]
fn replace_file(tmp_path: &Path, target: &Path) -> std::io::Result<()> {
    if fs::rename(tmp_path, target).is_ok() {
        return Ok(());
    }
    // On Windows, rename onto an existing target can fail with AlreadyExists; fall back to
    // remove + rename while the store mutex serializes all writers.
    if target.exists() {
        fs::remove_file(target)?;
    }
    fs::rename(tmp_path, target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::IpcErrorCode;
    use crate::preferences::model::{PriceScaleMode, Timeframe, TimezoneMode};
    use tempfile::tempdir;

    #[test]
    fn missing_preferences_file_returns_defaults_without_warning_or_creating_file() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());

        let result = store.load();

        assert_eq!(result.preferences, DesktopPreferences::default());
        assert_eq!(result.warning, None);
        assert!(!store.file_path().exists());
    }

    #[test]
    fn save_and_load_round_trip_uses_versioned_envelope_and_atomic_replacement() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());

        let mut prefs = DesktopPreferences {
            instrument: "nasdaq:aapl".to_string(),
            timeframe: Timeframe::H4,
            timezone: TimezoneMode::Utc,
            rsi_pane_height: 0.35,
            ..Default::default()
        };
        prefs.price_scale.mode = PriceScaleMode::Log;
        prefs.price_scale.auto_fit = false;
        prefs.indicator_preferences.rsi.enabled = true;
        prefs.indicator_preferences.rsi.length = 21;
        prefs.indicator_preferences.bollinger.enabled = true;
        prefs.indicator_preferences.bollinger.multiplier = 2.5;

        store.save(prefs).unwrap();

        // Confirm no stray temp files remain
        let entries: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![PREFERENCES_FILENAME]);

        // Confirm versioned envelope on disk
        let disk_json: Value =
            serde_json::from_str(&fs::read_to_string(store.file_path()).unwrap()).unwrap();
        assert_eq!(disk_json["version"], CURRENT_PREFERENCES_VERSION);
        assert_eq!(disk_json["preferences"]["instrument"], "NASDAQ:AAPL");

        let loaded = store.load();
        assert_eq!(loaded.warning, None);
        assert_eq!(loaded.preferences.instrument, "NASDAQ:AAPL");
        assert_eq!(loaded.preferences.timeframe, Timeframe::H4);
        assert_eq!(loaded.preferences.timezone, TimezoneMode::Utc);
        assert_eq!(loaded.preferences.price_scale.mode, PriceScaleMode::Log);
        assert!(!loaded.preferences.price_scale.auto_fit);
        assert_eq!(loaded.preferences.rsi_pane_height, 0.35);
        assert!(loaded.preferences.indicator_preferences.rsi.enabled);
        assert_eq!(loaded.preferences.indicator_preferences.rsi.length, 21);
        assert!(loaded.preferences.indicator_preferences.bollinger.enabled);
        assert_eq!(
            loaded
                .preferences
                .indicator_preferences
                .bollinger
                .multiplier,
            2.5
        );
    }

    #[test]
    fn invalid_individual_fields_default_independently_while_preserving_valid_fields() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());
        fs::write(
            store.file_path(),
            r#"{
                "version": 1,
                "preferences": {
                    "instrument": "KRAKEN:ETH/USD",
                    "timeframe": "INVALID_TF",
                    "rsiPaneHeight": 99.0,
                    "timezone": "utc",
                    "priceScale": { "autoFit": false, "mode": "bogus" },
                    "indicatorPreferences": {
                        "rsi": { "enabled": true, "length": 9999 },
                        "bollinger": { "enabled": true, "length": 30, "multiplier": 2.33 }
                    }
                }
            }"#,
        )
        .unwrap();

        let loaded = store.load();
        assert_eq!(loaded.warning, None);
        assert_eq!(loaded.preferences.instrument, "KRAKEN:ETH/USD");
        assert_eq!(loaded.preferences.timeframe, Timeframe::D1);
        assert_eq!(loaded.preferences.rsi_pane_height, 0.25);
        assert_eq!(loaded.preferences.timezone, TimezoneMode::Utc);
        assert!(!loaded.preferences.price_scale.auto_fit);
        assert_eq!(loaded.preferences.price_scale.mode, PriceScaleMode::Linear);
        assert!(loaded.preferences.indicator_preferences.rsi.enabled);
        assert_eq!(loaded.preferences.indicator_preferences.rsi.length, 14);
        assert!(loaded.preferences.indicator_preferences.bollinger.enabled);
        assert_eq!(
            loaded.preferences.indicator_preferences.bollinger.length,
            30
        );
        assert_eq!(
            loaded
                .preferences
                .indicator_preferences
                .bollinger
                .multiplier,
            2.0
        );
    }

    #[test]
    fn malformed_and_unsupported_files_are_preserved_with_warning() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());

        let corrupt_content = "{ this is not valid json";
        fs::write(store.file_path(), corrupt_content).unwrap();
        let loaded = store.load();
        assert_eq!(loaded.preferences, DesktopPreferences::default());
        assert!(loaded.warning.is_some());
        assert_eq!(
            fs::read_to_string(store.file_path()).unwrap(),
            corrupt_content
        );

        let future_content = r#"{"version": 99, "preferences": {"instrument": "KRAKEN:ETH/USD"}}"#;
        fs::write(store.file_path(), future_content).unwrap();
        let loaded_future = store.load();
        assert_eq!(loaded_future.preferences, DesktopPreferences::default());
        assert!(loaded_future.warning.is_some());
        assert_eq!(
            fs::read_to_string(store.file_path()).unwrap(),
            future_content
        );
    }

    #[test]
    fn save_rejects_invalid_submitted_values_with_invalid_input_and_preserves_existing_file() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());
        store.save(DesktopPreferences::default()).unwrap();
        let before = fs::read_to_string(store.file_path()).unwrap();

        let bad = DesktopPreferences {
            rsi_pane_height: 0.99,
            ..Default::default()
        };
        let err = store.save(bad).unwrap_err();
        assert_eq!(err.code, IpcErrorCode::InvalidInput);
        assert_eq!(fs::read_to_string(store.file_path()).unwrap(), before);
    }

    #[test]
    fn save_failure_returns_storage_failure_and_preserves_blocking_file() {
        let dir = tempdir().unwrap();
        let blocking_file = dir.path().join("blocked-config-dir");
        fs::write(&blocking_file, b"untouched").unwrap();

        let store = PreferencesStore::new(&blocking_file);
        let err = store.save(DesktopPreferences::default()).unwrap_err();
        assert_eq!(err.code, IpcErrorCode::StorageFailure);
        assert_eq!(fs::read(&blocking_file).unwrap(), b"untouched");
    }

    #[test]
    fn unreadable_preferences_path_returns_defaults_with_warning_and_preserves_path() {
        let dir = tempdir().unwrap();
        let store = PreferencesStore::new(dir.path());
        // Create a directory where preferences.json is expected so read_to_string fails.
        fs::create_dir_all(store.file_path()).unwrap();

        let loaded = store.load();
        assert_eq!(loaded.preferences, DesktopPreferences::default());
        assert!(loaded.warning.is_some());
        assert!(store.file_path().is_dir());
    }

    #[test]
    fn concurrent_saves_are_serialized_and_leave_valid_atomic_file() {
        use std::sync::Arc;
        use std::thread;

        let dir = tempdir().unwrap();
        let store = Arc::new(PreferencesStore::new(dir.path()));
        let timeframes = [
            Timeframe::H1,
            Timeframe::H4,
            Timeframe::D1,
            Timeframe::W1,
            Timeframe::M1,
        ];

        let handles: Vec<_> = (0..10)
            .map(|idx| {
                let store = Arc::clone(&store);
                let tf = timeframes[idx % timeframes.len()];
                thread::spawn(move || {
                    let prefs = DesktopPreferences {
                        timeframe: tf,
                        rsi_pane_height: 0.2 + (idx as f64) * 0.02,
                        ..Default::default()
                    };
                    store.save(prefs).unwrap();
                })
            })
            .collect();

        for handle in handles {
            handle.join().unwrap();
        }

        let loaded = store.load();
        assert_eq!(loaded.warning, None);
        assert!(timeframes.contains(&loaded.preferences.timeframe));

        let entries: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![PREFERENCES_FILENAME]);
    }
}
