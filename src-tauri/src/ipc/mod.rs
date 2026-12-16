use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow, ipc::Channel};

use crate::drawing_templates::{DrawingTemplate, DrawingTemplatesResponse};
use crate::drawings::{Drawing, DrawingsResponse};
use crate::lifecycle::AppStartup;
use crate::live::{
    LiveDeliveryManager, LiveFrame, LiveHealth, LiveToken, SubscribeLiveResponse,
    TauriChannelSender,
};
use crate::market::{CandlesResponse, InstrumentsResponse};
use crate::preferences::{DesktopPreferences, LoadPreferencesResult};
use crate::provider_settings::{
    ProviderConfiguration, ProviderConfigurationInput, TestProviderConfigurationResult,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IpcErrorCode {
    InvalidInput,
    NotFound,
    TemplateNameConflict,
    TemplateRevisionConflict,
    ProviderUnavailable,
    ProviderFailure,
    ProviderAuthenticationFailed,
    ProviderFeedAccessDenied,
    StorageFailure,
    SubscriptionSuperseded,
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub code: IpcErrorCode,
    pub message: String,
}

impl IpcError {
    pub fn new(code: IpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn storage_failure(message: impl Into<String>) -> Self {
        Self::new(IpcErrorCode::StorageFailure, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(IpcErrorCode::Internal, message)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum StartupState {
    Initializing,
    Ready,
}

#[tauri::command]
pub fn get_startup_state(startup: State<'_, Arc<AppStartup>>) -> Result<StartupState, IpcError> {
    startup.observe()
}

#[tauri::command]
pub async fn load_preferences(
    startup: State<'_, Arc<AppStartup>>,
) -> Result<LoadPreferencesResult, IpcError> {
    let store = startup.require_preferences()?;
    tokio::task::spawn_blocking(move || store.load())
        .await
        .map_err(|_| IpcError::internal("Preferences load task failed."))
}

#[tauri::command]
pub async fn save_preferences(
    startup: State<'_, Arc<AppStartup>>,
    preferences: DesktopPreferences,
) -> Result<(), IpcError> {
    let store = startup.require_preferences()?;
    tokio::task::spawn_blocking(move || store.save(preferences))
        .await
        .map_err(|_| IpcError::internal("Preferences save task failed."))?
}

#[tauri::command]
pub async fn list_instruments(
    startup: State<'_, Arc<AppStartup>>,
    query: Option<String>,
) -> Result<InstrumentsResponse, IpcError> {
    let service = startup.require_instruments()?;
    service.list_instruments(query.as_deref()).await
}

#[tauri::command]
pub async fn load_candles(
    startup: State<'_, Arc<AppStartup>>,
    instrument: String,
    timeframe: String,
) -> Result<CandlesResponse, IpcError> {
    let service = startup.require_candles()?;
    service.load_candles(&instrument, &timeframe).await
}

#[tauri::command]
pub async fn list_drawings(
    startup: State<'_, Arc<AppStartup>>,
    instrument: String,
) -> Result<DrawingsResponse, IpcError> {
    let service = startup.require_drawings()?;
    service.list_drawings(&instrument).await
}

#[tauri::command]
pub async fn create_drawing(
    startup: State<'_, Arc<AppStartup>>,
    input: serde_json::Value,
) -> Result<Drawing, IpcError> {
    let service = startup.require_drawings()?;
    service.create_drawing(input).await
}

#[tauri::command]
pub async fn update_drawing(
    startup: State<'_, Arc<AppStartup>>,
    id: String,
    input: serde_json::Value,
) -> Result<Drawing, IpcError> {
    let service = startup.require_drawings()?;
    service.update_drawing(&id, input).await
}

#[tauri::command]
pub async fn delete_drawing(
    startup: State<'_, Arc<AppStartup>>,
    id: String,
) -> Result<(), IpcError> {
    let service = startup.require_drawings()?;
    service.delete_drawing(&id).await
}

#[tauri::command]
pub async fn list_drawing_templates(
    startup: State<'_, Arc<AppStartup>>,
    r#type: String,
) -> Result<DrawingTemplatesResponse, IpcError> {
    let service = startup.require_drawing_templates()?;
    service.list_drawing_templates(&r#type).await
}

#[tauri::command]
pub async fn create_drawing_template(
    startup: State<'_, Arc<AppStartup>>,
    input: serde_json::Value,
) -> Result<DrawingTemplate, IpcError> {
    let service = startup.require_drawing_templates()?;
    service.create_drawing_template(input).await
}

#[tauri::command]
pub async fn rename_drawing_template(
    startup: State<'_, Arc<AppStartup>>,
    id: String,
    name: String,
) -> Result<DrawingTemplate, IpcError> {
    let service = startup.require_drawing_templates()?;
    service.rename_drawing_template(&id, &name).await
}

#[tauri::command]
pub async fn overwrite_drawing_template(
    startup: State<'_, Arc<AppStartup>>,
    id: String,
    revision: serde_json::Value,
    style: serde_json::Value,
) -> Result<DrawingTemplate, IpcError> {
    let service = startup.require_drawing_templates()?;
    service
        .overwrite_drawing_template(&id, revision, style)
        .await
}

#[tauri::command]
pub async fn delete_drawing_template(
    startup: State<'_, Arc<AppStartup>>,
    id: String,
    revision: serde_json::Value,
) -> Result<(), IpcError> {
    let service = startup.require_drawing_templates()?;
    service.delete_drawing_template(&id, revision).await
}

#[tauri::command]
pub async fn get_provider_configuration(
    startup: State<'_, Arc<AppStartup>>,
) -> Result<ProviderConfiguration, IpcError> {
    let service = startup.require_provider_settings()?;
    service.get_configuration().await
}

#[tauri::command]
pub async fn test_provider_configuration(
    startup: State<'_, Arc<AppStartup>>,
    input: ProviderConfigurationInput,
) -> Result<TestProviderConfigurationResult, IpcError> {
    let service = startup.require_provider_settings()?;
    service.test_configuration(input).await
}

#[tauri::command]
pub async fn apply_provider_configuration(
    startup: State<'_, Arc<AppStartup>>,
    input: ProviderConfigurationInput,
) -> Result<ProviderConfiguration, IpcError> {
    let service = startup.require_provider_settings()?;
    service.apply_configuration(input).await
}

#[tauri::command]
pub async fn clear_provider_credentials(
    startup: State<'_, Arc<AppStartup>>,
) -> Result<ProviderConfiguration, IpcError> {
    let service = startup.require_provider_settings()?;
    service.clear_credentials().await
}

#[tauri::command]
pub async fn subscribe_live(
    window: WebviewWindow,
    startup: State<'_, Arc<AppStartup>>,
    live: State<'_, Arc<LiveDeliveryManager>>,
    subscription: LiveToken,
    instrument: String,
    timeframe: String,
    on_event: Channel<LiveFrame>,
) -> Result<SubscribeLiveResponse, IpcError> {
    let _ = startup.require_db()?;
    live.subscribe_live(
        window.label(),
        subscription,
        &instrument,
        &timeframe,
        Box::new(TauriChannelSender(on_event)),
    )
    .await
}

#[tauri::command]
pub fn ack_live(
    window: WebviewWindow,
    live: State<'_, Arc<LiveDeliveryManager>>,
    subscription: LiveToken,
    sequence: u64,
) -> Result<LiveHealth, IpcError> {
    live.ack_live(window.label(), &subscription, sequence)
}

#[tauri::command]
pub fn unsubscribe_live(
    window: WebviewWindow,
    live: State<'_, Arc<LiveDeliveryManager>>,
    subscription: LiveToken,
) -> Result<(), IpcError> {
    live.unsubscribe_live(window.label(), &subscription)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_startup_state_variants_matching_ipc_contract() {
        assert_eq!(
            serde_json::to_string(&StartupState::Initializing).unwrap(),
            r#"{"state":"initializing"}"#
        );
        assert_eq!(
            serde_json::to_string(&StartupState::Ready).unwrap(),
            r#"{"state":"ready"}"#
        );
    }

    #[test]
    fn serializes_all_canonical_ipc_error_codes() {
        let cases = [
            (IpcErrorCode::InvalidInput, "invalid_input"),
            (IpcErrorCode::NotFound, "not_found"),
            (IpcErrorCode::TemplateNameConflict, "template_name_conflict"),
            (
                IpcErrorCode::TemplateRevisionConflict,
                "template_revision_conflict",
            ),
            (IpcErrorCode::ProviderUnavailable, "provider_unavailable"),
            (IpcErrorCode::ProviderFailure, "provider_failure"),
            (
                IpcErrorCode::ProviderAuthenticationFailed,
                "provider_authentication_failed",
            ),
            (
                IpcErrorCode::ProviderFeedAccessDenied,
                "provider_feed_access_denied",
            ),
            (IpcErrorCode::StorageFailure, "storage_failure"),
            (
                IpcErrorCode::SubscriptionSuperseded,
                "subscription_superseded",
            ),
            (IpcErrorCode::Internal, "internal"),
        ];

        for (code, expected) in cases {
            let err = IpcError::new(code, "readable message");
            let json = serde_json::to_value(&err).unwrap();
            assert_eq!(json["code"], expected);
            assert_eq!(json["message"], "readable message");
        }
    }
}
