pub mod candles;
pub mod drawing_templates;
pub mod drawings;
pub mod instruments;
pub mod ipc;
pub mod lifecycle;
pub mod live;
pub mod market;
pub mod persistence;
pub mod preferences;
pub mod provider_settings;
pub mod providers;

use std::sync::Arc;

use tauri::Manager;

use crate::lifecycle::{AppStartup, AppStartupConfig, ShutdownCoordinator};
use crate::live::{LiveDeliveryManager, RoutingLiveSource};
use crate::providers::alpaca_live::{AlpacaLiveHub, AlpacaLiveHubOptions, HttpAlpacaMarketClock};
use crate::providers::kraken_live::KrakenLiveHub;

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

            let kraken_base_url = {
                #[cfg(feature = "e2e")]
                {
                    overrides.kraken_base_url.clone()
                }
                #[cfg(not(feature = "e2e"))]
                {
                    None
                }
            };

            let alpaca_base_url = {
                #[cfg(feature = "e2e")]
                {
                    overrides.alpaca_base_url.clone()
                }
                #[cfg(not(feature = "e2e"))]
                {
                    None
                }
            };

            let kraken_ws_url = {
                #[cfg(feature = "e2e")]
                {
                    overrides.kraken_ws_url.clone()
                }
                #[cfg(not(feature = "e2e"))]
                {
                    None
                }
            };

            let alpaca_ws_url = {
                #[cfg(feature = "e2e")]
                {
                    overrides.alpaca_ws_url.clone()
                }
                #[cfg(not(feature = "e2e"))]
                {
                    None
                }
            };

            let rt_handle = tauri::async_runtime::handle().inner().clone();
            let alpaca_hub = AlpacaLiveHub::spawn_on(
                &rt_handle,
                AlpacaLiveHubOptions {
                    ws_base_url_override: alpaca_ws_url,
                    clock: Arc::new(HttpAlpacaMarketClock::new(alpaca_base_url.clone())),
                    ..Default::default()
                },
            );

            let kraken_hub = Arc::new(KrakenLiveHub::new(kraken_ws_url));
            let live_source =
                RoutingLiveSource::new(Arc::new(alpaca_hub.clone()), kraken_hub.clone());
            let live_manager = Arc::new(LiveDeliveryManager::with_default_budgets(Arc::new(
                live_source,
            )));

            let startup = match (data_dir, config_dir) {
                (Ok(data_dir), Ok(config_dir)) => {
                    AppStartup::begin_initialization_with_config(AppStartupConfig {
                        data_dir,
                        config_dir,
                        kraken_base_url,
                        alpaca_base_url,
                        alpaca_live: Some((alpaca_hub.clone(), rt_handle)),
                        live_manager: Some(Arc::clone(&live_manager)),
                    })
                }
                _ => Arc::new(AppStartup::new_failed(
                    "Local storage directories could not be resolved for this operating system.",
                )),
            };

            let shutdown = Arc::new(ShutdownCoordinator::new());

            app.manage(startup);
            app.manage(shutdown);
            app.manage(alpaca_hub);
            app.manage(kraken_hub);
            app.manage(live_manager);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                let live = webview.state::<Arc<LiveDeliveryManager>>();
                live.on_page_load_started(webview.label());
                if let Ok(service) = webview.state::<Arc<AppStartup>>().require_candles() {
                    service.cancel_archive(webview.label(), None);
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let live = window.state::<Arc<LiveDeliveryManager>>();
                live.on_window_destroyed(window.label());
                if let Ok(service) = window.state::<Arc<AppStartup>>().require_candles() {
                    service.cancel_archive(window.label(), None);
                }
            }
        });
    #[cfg(not(feature = "e2e"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        ipc::get_startup_state,
        ipc::retry_startup,
        ipc::load_preferences,
        ipc::save_preferences,
        ipc::list_instruments,
        ipc::load_candles,
        ipc::backfill_history,
        ipc::cancel_history,
        ipc::list_drawings,
        ipc::create_drawing,
        ipc::update_drawing,
        ipc::delete_drawing,
        ipc::list_drawing_templates,
        ipc::create_drawing_template,
        ipc::rename_drawing_template,
        ipc::overwrite_drawing_template,
        ipc::delete_drawing_template,
        ipc::get_provider_configuration,
        ipc::test_provider_configuration,
        ipc::apply_provider_configuration,
        ipc::clear_provider_credentials,
        ipc::prepare_shutdown,
        ipc::subscribe_live,
        ipc::ack_live,
        ipc::unsubscribe_live
    ]);

    #[cfg(feature = "e2e")]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            ipc::get_startup_state,
            ipc::retry_startup,
            ipc::load_preferences,
            ipc::save_preferences,
            ipc::list_instruments,
            ipc::load_candles,
            ipc::backfill_history,
            ipc::cancel_history,
            ipc::list_drawings,
            ipc::create_drawing,
            ipc::update_drawing,
            ipc::delete_drawing,
            ipc::list_drawing_templates,
            ipc::create_drawing_template,
            ipc::rename_drawing_template,
            ipc::overwrite_drawing_template,
            ipc::delete_drawing_template,
            ipc::get_provider_configuration,
            ipc::test_provider_configuration,
            ipc::apply_provider_configuration,
            ipc::clear_provider_credentials,
            ipc::prepare_shutdown,
            ipc::subscribe_live,
            ipc::ack_live,
            ipc::unsubscribe_live,
            ipc::e2e_set_hold_writes,
            ipc::e2e_set_fail_next_write,
            ipc::e2e_get_write_gate_status
        ])
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .build(tauri::generate_context!())
        .expect("error while building ai-tradingeye desktop application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let live = app_handle.state::<Arc<LiveDeliveryManager>>();
                live.on_app_exit();
                let alpaca_hub = app_handle.state::<AlpacaLiveHub>();
                alpaca_hub.shutdown();
                let kraken_hub = app_handle.state::<Arc<KrakenLiveHub>>();
                kraken_hub.shutdown();
            }
        });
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
