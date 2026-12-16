use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use reqwest::Client;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::now_millis;
use crate::provider_settings::model::{AlpacaFeed, AlpacaRuntimeConfig};

pub const ALPACA_PAPER_TRADING_BASE_URL: &str = "https://paper-api.alpaca.markets";
pub const ALPACA_LIVE_TRADING_BASE_URL: &str = "https://api.alpaca.markets";
pub const ALPACA_DATA_BASE_URL: &str = "https://data.alpaca.markets";

const DELAYED_SIP_SAFETY_MARGIN_SECONDS: i64 = 16 * 60;
const VALIDATION_TIMEOUT_SECONDS: u64 = 15;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlpacaValidationError {
    AuthenticationFailed,
    FeedAccessDenied { feed: AlpacaFeed },
    ProviderFailure(String),
}

impl AlpacaValidationError {
    pub fn into_ipc_error(self) -> IpcError {
        match self {
            Self::AuthenticationFailed => IpcError::new(
                IpcErrorCode::ProviderAuthenticationFailed,
                "Alpaca authentication failed. Verify your API key ID, secret key, and account mode.",
            ),
            Self::FeedAccessDenied { feed } => IpcError::new(
                IpcErrorCode::ProviderFeedAccessDenied,
                format!(
                    "Alpaca account does not have access to the {} data feed.",
                    feed.as_str()
                ),
            ),
            Self::ProviderFailure(message) => IpcError::new(IpcErrorCode::ProviderFailure, message),
        }
    }
}

impl fmt::Display for AlpacaValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.clone().into_ipc_error().message)
    }
}

impl std::error::Error for AlpacaValidationError {}

impl From<AlpacaValidationError> for IpcError {
    fn from(value: AlpacaValidationError) -> Self {
        value.into_ipc_error()
    }
}

pub trait AlpacaCredentialValidator: Send + Sync {
    fn validate(
        &self,
        config: &AlpacaRuntimeConfig,
    ) -> BoxFuture<'_, Result<(), AlpacaValidationError>>;
}

#[derive(Clone)]
pub struct AlpacaHttpValidator {
    client: Client,
    base_url_override: Option<String>,
    now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl fmt::Debug for AlpacaHttpValidator {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AlpacaHttpValidator")
            .field("has_base_url_override", &self.base_url_override.is_some())
            .finish()
    }
}

impl AlpacaHttpValidator {
    pub fn new(base_url_override: Option<String>) -> Self {
        Self::with_clock(base_url_override, Arc::new(now_millis))
    }

    pub fn with_clock(
        base_url_override: Option<String>,
        now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        let normalized_override = base_url_override
            .map(|url| url.trim().trim_end_matches('/').to_string())
            .filter(|url| !url.is_empty());

        let client = Client::builder()
            .timeout(Duration::from_secs(VALIDATION_TIMEOUT_SECONDS))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            client,
            base_url_override: normalized_override,
            now_ms,
        }
    }

    fn resolve_trading_base_url(&self, paper: bool) -> &str {
        if let Some(override_url) = self.base_url_override.as_deref() {
            override_url
        } else if paper {
            ALPACA_PAPER_TRADING_BASE_URL
        } else {
            ALPACA_LIVE_TRADING_BASE_URL
        }
    }

    fn resolve_data_base_url(&self) -> &str {
        self.base_url_override
            .as_deref()
            .unwrap_or(ALPACA_DATA_BASE_URL)
    }

    fn build_feed_check_url(&self, feed: AlpacaFeed) -> String {
        let base = self.resolve_data_base_url();
        let rest_feed = feed.rest_feed();
        match feed {
            AlpacaFeed::DelayedSip => {
                let end_seconds = ((self.now_ms)() / 1_000) - DELAYED_SIP_SAFETY_MARGIN_SECONDS;
                let end_iso = format_unix_seconds_rfc3339(end_seconds);
                format!(
                    "{base}/v2/stocks/bars?symbols=AAPL&timeframe=1Day&limit=1&feed={rest_feed}&end={end_iso}"
                )
            }
            AlpacaFeed::Sip | AlpacaFeed::Iex => {
                format!(
                    "{base}/v2/stocks/bars?symbols=AAPL&timeframe=1Day&limit=1&feed={rest_feed}"
                )
            }
        }
    }
}

impl AlpacaCredentialValidator for AlpacaHttpValidator {
    fn validate(
        &self,
        config: &AlpacaRuntimeConfig,
    ) -> BoxFuture<'_, Result<(), AlpacaValidationError>> {
        let config = config.clone();
        Box::pin(async move {
            let account_url = format!("{}/v2/account", self.resolve_trading_base_url(config.paper));
            let account_response = self
                .client
                .get(&account_url)
                .header("APCA-API-KEY-ID", &config.key_id)
                .header("APCA-API-SECRET-KEY", &config.secret_key)
                .header("accept", "application/json")
                .send()
                .await
                .map_err(|_| {
                    AlpacaValidationError::ProviderFailure(
                        "Unable to reach Alpaca to validate credentials.".to_string(),
                    )
                })?;

            let account_status = account_response.status().as_u16();
            if account_status == 401 || account_status == 403 {
                return Err(AlpacaValidationError::AuthenticationFailed);
            }
            if !account_response.status().is_success() {
                return Err(AlpacaValidationError::ProviderFailure(format!(
                    "Alpaca account validation failed with HTTP {account_status}."
                )));
            }

            let feed_url = self.build_feed_check_url(config.feed);
            let feed_response = self
                .client
                .get(&feed_url)
                .header("APCA-API-KEY-ID", &config.key_id)
                .header("APCA-API-SECRET-KEY", &config.secret_key)
                .header("accept", "application/json")
                .send()
                .await
                .map_err(|_| {
                    AlpacaValidationError::ProviderFailure(
                        "Unable to reach Alpaca market data endpoint to verify feed access."
                            .to_string(),
                    )
                })?;

            let feed_status = feed_response.status().as_u16();
            if feed_status == 401 {
                return Err(AlpacaValidationError::AuthenticationFailed);
            }
            if feed_status == 403 {
                return Err(AlpacaValidationError::FeedAccessDenied { feed: config.feed });
            }
            if !feed_response.status().is_success() {
                return Err(AlpacaValidationError::ProviderFailure(format!(
                    "Alpaca feed validation failed with HTTP {feed_status}."
                )));
            }

            Ok(())
        })
    }
}

/// Converts a Unix timestamp in seconds into UTC RFC 3339 (`YYYY-MM-DDTHH:MM:SSZ`) without extra crates.
pub fn format_unix_seconds_rfc3339(unix_seconds: i64) -> String {
    let secs = unix_seconds.max(0);
    let days = secs.div_euclid(86_400);
    let seconds_of_day = secs.rem_euclid(86_400);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_fake_alpaca(
        responses: Vec<(u16, &'static str)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let mut recorded = Vec::new();
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap();
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                recorded.push(request);
                let reply = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
            recorded
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn formats_unix_seconds_to_rfc3339() {
        assert_eq!(format_unix_seconds_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(
            format_unix_seconds_rfc3339(1_704_067_200),
            "2024-01-01T00:00:00Z"
        );
        assert_eq!(
            format_unix_seconds_rfc3339(1_709_164_800),
            "2024-02-29T00:00:00Z"
        );
    }

    #[tokio::test]
    async fn validates_account_and_delayed_sip_feed_against_fake_alpaca() {
        let (base_url, server) =
            spawn_fake_alpaca(vec![(200, r#"{"id":"acc-1"}"#), (200, r#"{"bars":{}}"#)]).await;

        let validator =
            AlpacaHttpValidator::with_clock(Some(base_url), Arc::new(|| 1_704_068_160_000));
        let config = AlpacaRuntimeConfig {
            key_id: "PK_TEST_KEY".to_string(),
            secret_key: "SK_TEST_SECRET".to_string(),
            feed: AlpacaFeed::DelayedSip,
            paper: true,
        };

        validator.validate(&config).await.unwrap();
        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].starts_with("GET /v2/account HTTP/1.1"));
        assert!(requests[0].contains("apca-api-key-id: PK_TEST_KEY"));
        assert!(requests[0].contains("apca-api-secret-key: SK_TEST_SECRET"));
        assert!(requests[1].contains("GET /v2/stocks/bars?"));
        assert!(requests[1].contains("feed=sip"));
        assert!(requests[1].contains("end=2024-01-01T00:00:00Z"));
    }

    #[tokio::test]
    async fn maps_account_401_to_authentication_failed_without_leaking_secrets() {
        let (base_url, _server) =
            spawn_fake_alpaca(vec![(401, r#"{"message":"forbidden PK_SECRET_ECHO"}"#)]).await;

        let validator = AlpacaHttpValidator::new(Some(base_url));
        let config = AlpacaRuntimeConfig {
            key_id: "PK_SECRET_ECHO".to_string(),
            secret_key: "SK_SECRET_ECHO".to_string(),
            feed: AlpacaFeed::DelayedSip,
            paper: true,
        };

        let err = validator.validate(&config).await.unwrap_err();
        assert_eq!(err, AlpacaValidationError::AuthenticationFailed);
        let ipc_err = err.into_ipc_error();
        assert_eq!(ipc_err.code, IpcErrorCode::ProviderAuthenticationFailed);
        assert!(!ipc_err.message.contains("PK_SECRET_ECHO"));
        assert!(!ipc_err.message.contains("SK_SECRET_ECHO"));
    }

    #[tokio::test]
    async fn maps_data_403_to_feed_access_denied() {
        let (base_url, _server) = spawn_fake_alpaca(vec![
            (200, r#"{"id":"acc-1"}"#),
            (
                403,
                r#"{"message":"subscription does not permit querying sip"}"#,
            ),
        ])
        .await;

        let validator = AlpacaHttpValidator::new(Some(base_url));
        let config = AlpacaRuntimeConfig {
            key_id: "PK_TEST".to_string(),
            secret_key: "SK_TEST".to_string(),
            feed: AlpacaFeed::Sip,
            paper: false,
        };

        let err = validator.validate(&config).await.unwrap_err();
        assert_eq!(
            err,
            AlpacaValidationError::FeedAccessDenied {
                feed: AlpacaFeed::Sip
            }
        );
        let ipc_err = err.into_ipc_error();
        assert_eq!(ipc_err.code, IpcErrorCode::ProviderFeedAccessDenied);
    }
}
