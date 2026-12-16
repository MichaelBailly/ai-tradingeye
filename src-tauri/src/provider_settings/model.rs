use std::fmt;

use serde::{Deserialize, Serialize};

use crate::ipc::{IpcError, IpcErrorCode};

pub const ALPACA_PROVIDER_KEY: &str = "alpaca";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlpacaFeed {
    #[default]
    DelayedSip,
    Sip,
    Iex,
}

impl AlpacaFeed {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DelayedSip => "delayed_sip",
            Self::Sip => "sip",
            Self::Iex => "iex",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "delayed_sip" => Some(Self::DelayedSip),
            "sip" => Some(Self::Sip),
            "iex" => Some(Self::Iex),
            _ => None,
        }
    }

    /// Returns the feed query parameter used against Alpaca's REST bars endpoint.
    pub fn rest_feed(self) -> &'static str {
        match self {
            Self::DelayedSip | Self::Sip => "sip",
            Self::Iex => "iex",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlpacaProviderConfiguration {
    pub configured: bool,
    pub feed: AlpacaFeed,
    pub paper: bool,
}

impl Default for AlpacaProviderConfiguration {
    fn default() -> Self {
        Self {
            configured: false,
            feed: AlpacaFeed::DelayedSip,
            paper: true,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfiguration {
    pub alpaca: AlpacaProviderConfiguration,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlpacaCredentialsInput {
    pub key_id: String,
    pub secret_key: String,
}

impl fmt::Debug for AlpacaCredentialsInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AlpacaCredentialsInput")
            .field("key_id", &"<redacted>")
            .field("secret_key", &"<redacted>")
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfigurationInput {
    pub credentials: Option<AlpacaCredentialsInput>,
    pub feed: String,
    pub paper: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProviderConfigurationResult {
    pub valid: bool,
}

/// Internal runtime Alpaca configuration. Never serialized to IPC or logged.
#[derive(Clone, PartialEq, Eq)]
pub struct AlpacaRuntimeConfig {
    pub key_id: String,
    pub secret_key: String,
    pub feed: AlpacaFeed,
    pub paper: bool,
}

impl fmt::Debug for AlpacaRuntimeConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AlpacaRuntimeConfig")
            .field("key_id", &"<redacted>")
            .field("secret_key", &"<redacted>")
            .field("feed", &self.feed)
            .field("paper", &self.paper)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderConfigChangeKind {
    Initial,
    Applied {
        feed_changed: bool,
        credentials_or_account_changed: bool,
    },
    Cleared,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderInvalidationEvent {
    pub generation: u64,
    pub kind: ProviderConfigChangeKind,
    pub alpaca: AlpacaProviderConfiguration,
}

pub fn validate_feed(raw: &str) -> Result<AlpacaFeed, IpcError> {
    AlpacaFeed::parse(raw).ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::InvalidInput,
            "Invalid Alpaca data feed. Expected delayed_sip, sip, or iex.",
        )
    })
}

pub fn validate_replacement_credentials(
    input: &AlpacaCredentialsInput,
) -> Result<(String, String), IpcError> {
    let key_id = input.key_id.trim();
    let secret_key = input.secret_key.trim();
    if key_id.is_empty() || secret_key.is_empty() {
        return Err(IpcError::new(
            IpcErrorCode::InvalidInput,
            "Both Alpaca API key ID and secret key must be provided.",
        ));
    }
    Ok((key_id.to_string(), secret_key.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_provider_configuration_uses_delayed_sip_and_paper_mode() {
        let config = ProviderConfiguration::default();
        assert!(!config.alpaca.configured);
        assert_eq!(config.alpaca.feed, AlpacaFeed::DelayedSip);
        assert!(config.alpaca.paper);

        let json = serde_json::to_value(&config).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "alpaca": {
                    "configured": false,
                    "feed": "delayed_sip",
                    "paper": true
                }
            })
        );
    }

    #[test]
    fn debug_formatting_never_leaks_credentials() {
        let input = AlpacaCredentialsInput {
            key_id: "PK_SUPER_SECRET_KEY_ID".to_string(),
            secret_key: "SK_SUPER_SECRET_VALUE".to_string(),
        };
        let input_debug = format!("{input:?}");
        assert!(!input_debug.contains("PK_SUPER_SECRET_KEY_ID"));
        assert!(!input_debug.contains("SK_SUPER_SECRET_VALUE"));

        let runtime = AlpacaRuntimeConfig {
            key_id: "PK_RUNTIME_KEY".to_string(),
            secret_key: "SK_RUNTIME_SECRET".to_string(),
            feed: AlpacaFeed::Sip,
            paper: false,
        };
        let runtime_debug = format!("{runtime:?}");
        assert!(!runtime_debug.contains("PK_RUNTIME_KEY"));
        assert!(!runtime_debug.contains("SK_RUNTIME_SECRET"));
    }

    #[test]
    fn validates_feeds_and_rejects_incomplete_credentials() {
        assert_eq!(
            validate_feed("delayed_sip").unwrap(),
            AlpacaFeed::DelayedSip
        );
        assert_eq!(validate_feed("sip").unwrap(), AlpacaFeed::Sip);
        assert_eq!(validate_feed("iex").unwrap(), AlpacaFeed::Iex);
        assert_eq!(
            validate_feed("invalid").unwrap_err().code,
            IpcErrorCode::InvalidInput
        );

        let incomplete = AlpacaCredentialsInput {
            key_id: "PK123".to_string(),
            secret_key: "   ".to_string(),
        };
        assert_eq!(
            validate_replacement_credentials(&incomplete)
                .unwrap_err()
                .code,
            IpcErrorCode::InvalidInput
        );
    }
}
