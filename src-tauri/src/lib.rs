pub mod ipc;
pub mod lifecycle;
pub mod persistence;
pub mod preferences;

use std::sync::Arc;

use tauri::Manager;

use crate::lifecycle::AppStartup;

/// Returns whether this binary was compiled with the dedicated E2E automation feature.
pub const fn is_e2e_automation_enabled() -> bool {
    cfg!(feature = "e2e")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .setup(|app| {
            #[cfg(feature = "e2e")]
            let overrides = {
                let overrides = lifecycle::e2e_overrides::E2eOverrides::from_env();
                app.manage(overrides.clone());
                overrides
            };

            let data_dir = {
                #[cfg(feature = "e2e")]
                let custom = overrides.data_dir.clone();
                #[cfg(not(feature = "e2e"))]
                let custom: Option<std::path::PathBuf> = None;

                match custom {
                    Some(path) => Ok(path),
                    None => app.path().app_local_data_dir(),
                }
            };

            let config_dir = {
                #[cfg(feature = "e2e")]
                let custom = overrides.config_dir.clone();
                #[cfg(not(feature = "e2e"))]
                let custom: Option<std::path::PathBuf> = None;

                match custom {
                    Some(path) => Ok(path),
                    None => app.path().app_config_dir(),
                }
            };

            let startup = match (data_dir, config_dir) {
                (Ok(data_dir), Ok(config_dir)) => {
                    AppStartup::begin_initialization(data_dir, config_dir)
                }
                _ => Arc::new(AppStartup::new_failed(
                    "Local storage directories could not be resolved for this operating system.",
                )),
            };

            app.manage(startup);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ipc::get_startup_state,
            ipc::load_preferences,
            ipc::save_preferences
        ]);

    #[cfg(feature = "e2e")]
    let builder = builder
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running ai-tradingeye desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automation_feature_flag_matches_build_configuration() {
        #[cfg(feature = "e2e")]
        assert!(is_e2e_automation_enabled());

        #[cfg(not(feature = "e2e"))]
        assert!(!is_e2e_automation_enabled());
    }
}
