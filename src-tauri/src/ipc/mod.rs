use serde::{Deserialize, Serialize};
use tauri::State;

use crate::lifecycle::AppStartup;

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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum StartupState {
    Initializing,
    Ready,
}

#[tauri::command]
pub fn get_startup_state(startup: State<'_, AppStartup>) -> Result<StartupState, IpcError> {
    startup.observe()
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
