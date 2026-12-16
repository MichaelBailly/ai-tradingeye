pub mod ipc;
pub mod lifecycle;
pub mod persistence;

use crate::lifecycle::AppStartup;

/// Returns whether this binary was compiled with the dedicated E2E automation feature.
pub const fn is_e2e_automation_enabled() -> bool {
    cfg!(feature = "e2e")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(AppStartup::new_ready())
        .invoke_handler(tauri::generate_handler![ipc::get_startup_state]);

    #[cfg(feature = "e2e")]
    let builder = {
        let overrides = lifecycle::e2e_overrides::E2eOverrides::from_env();
        builder
            .manage(overrides)
            .plugin(tauri_plugin_wdio::init())
            .plugin(tauri_plugin_wdio_webdriver::init())
    };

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
