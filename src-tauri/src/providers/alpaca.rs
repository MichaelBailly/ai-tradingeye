use std::collections::{HashMap, HashSet};
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{
    AssetClass, Candle, DataProvider, Instrument, ParsedInstrumentId, Timeframe, civil_from_days,
    days_from_civil, now_millis, parse_instrument_id,
};
use crate::provider_settings::validator::{
    ALPACA_DATA_BASE_URL, ALPACA_LIVE_TRADING_BASE_URL, ALPACA_PAPER_TRADING_BASE_URL,
    format_unix_seconds_rfc3339,
};
use crate::provider_settings::{AlpacaFeed, AlpacaRuntimeConfig};

pub const ALPACA_US_EQUITY_EXCHANGES: &[&str] = &[
    "NASDAQ", "NYSE", "ARCA", "BATS", "AMEX", "NYSEARCA", "IEX", "OTC",
];

/// 16-minute safety margin behind Alpaca's 15-minute `delayed_sip` boundary.
pub const DELAYED_SIP_SAFETY_MARGIN_MS: i64 = 16 * 60 * 1_000;

const DAY_MS: i64 = 86_400 * 1_000;
const MAX_BARS_PAGES: usize = 50;
const REQUEST_TIMEOUT_SECONDS: u64 = 30;
const RTH_OPEN_MINUTES: i64 = 9 * 60 + 30; // 09:30 America/New_York
const RTH_CLOSE_MINUTES: i64 = 16 * 60; // 16:00 America/New_York

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub fn is_supported_alpaca_exchange(exchange: &str) -> bool {
    ALPACA_US_EQUITY_EXCHANGES.contains(&exchange)
}

pub fn is_alpaca_instrument(parsed: &ParsedInstrumentId) -> bool {
    !parsed.symbol.contains('/') && is_supported_alpaca_exchange(&parsed.exchange)
}

pub const fn alpaca_timeframe_param(timeframe: Timeframe) -> &'static str {
    match timeframe {
        Timeframe::H1 => "1Hour",
        Timeframe::H4 => "4Hour",
        Timeframe::D1 => "1Day",
        Timeframe::W1 => "1Week",
        Timeframe::M1 => "1Month",
    }
}

/// Bounded initial lookbacks per Timeframe:
/// ~90 trading days (130 calendar days) for 1H, ~1y for 4H, ~5y for 1D, ~10y for 1W/1M.
pub const fn initial_lookback_ms(timeframe: Timeframe) -> i64 {
    match timeframe {
        Timeframe::H1 => 130 * DAY_MS,
        Timeframe::H4 => 365 * DAY_MS,
        Timeframe::D1 => 5 * 365 * DAY_MS,
        Timeframe::W1 => 10 * 365 * DAY_MS,
        Timeframe::M1 => 10 * 365 * DAY_MS,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlpacaApiError {
    AuthenticationFailed,
    FeedAccessDenied { feed: AlpacaFeed },
    RateLimited { endpoint: String },
    HttpStatus { endpoint: String, status: u16 },
    ProviderFailure(String),
}

impl AlpacaApiError {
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
            Self::RateLimited { endpoint } => IpcError::new(
                IpcErrorCode::ProviderFailure,
                format!("Alpaca {endpoint} rate limit exceeded (HTTP 429). Please retry shortly."),
            ),
            Self::HttpStatus { endpoint, status } => IpcError::new(
                IpcErrorCode::ProviderFailure,
                format!("Alpaca {endpoint} request failed with HTTP {status}."),
            ),
            Self::ProviderFailure(message) => IpcError::new(IpcErrorCode::ProviderFailure, message),
        }
    }
}

impl fmt::Display for AlpacaApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.clone().into_ipc_error().message)
    }
}

impl std::error::Error for AlpacaApiError {}

impl From<AlpacaApiError> for IpcError {
    fn from(value: AlpacaApiError) -> Self {
        value.into_ipc_error()
    }
}

pub trait AlpacaMarketClient: Send + Sync {
    fn fetch_assets(
        &self,
        config: &AlpacaRuntimeConfig,
    ) -> BoxFuture<'_, Result<Vec<Instrument>, AlpacaApiError>>;

    fn fetch_bars(
        &self,
        config: &AlpacaRuntimeConfig,
        symbol: String,
        timeframe: Timeframe,
        since: Option<i64>,
    ) -> BoxFuture<'_, Result<Vec<Candle>, AlpacaApiError>>;
}

#[derive(Clone)]
pub struct AlpacaRestClient {
    client: Client,
    base_url_override: Option<String>,
    now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl fmt::Debug for AlpacaRestClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AlpacaRestClient")
            .field("has_base_url_override", &self.base_url_override.is_some())
            .finish()
    }
}

impl AlpacaRestClient {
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
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECONDS))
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

    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        url: &str,
        query: &[(&str, String)],
        config: &AlpacaRuntimeConfig,
        endpoint_label: &str,
        is_market_data: bool,
    ) -> Result<T, AlpacaApiError> {
        let mut request = self
            .client
            .get(url)
            .header("APCA-API-KEY-ID", &config.key_id)
            .header("APCA-API-SECRET-KEY", &config.secret_key)
            .header("accept", "application/json");
        if !query.is_empty() {
            request = request.query(query);
        }

        let response = request.send().await.map_err(|_| {
            AlpacaApiError::ProviderFailure(format!(
                "Unable to reach Alpaca {endpoint_label} endpoint."
            ))
        })?;

        let status = response.status();
        let code = status.as_u16();
        if !status.is_success() {
            if code == 401 {
                return Err(AlpacaApiError::AuthenticationFailed);
            }
            if code == 403 {
                return if is_market_data {
                    Err(AlpacaApiError::FeedAccessDenied { feed: config.feed })
                } else {
                    Err(AlpacaApiError::AuthenticationFailed)
                };
            }
            if code == 429 {
                return Err(AlpacaApiError::RateLimited {
                    endpoint: endpoint_label.to_string(),
                });
            }
            return Err(AlpacaApiError::HttpStatus {
                endpoint: endpoint_label.to_string(),
                status: code,
            });
        }

        response.json::<T>().await.map_err(|_| {
            AlpacaApiError::ProviderFailure(format!(
                "Alpaca {endpoint_label} returned an invalid response payload."
            ))
        })
    }
}

impl AlpacaMarketClient for AlpacaRestClient {
    fn fetch_assets(
        &self,
        config: &AlpacaRuntimeConfig,
    ) -> BoxFuture<'_, Result<Vec<Instrument>, AlpacaApiError>> {
        let config = config.clone();
        Box::pin(async move {
            let url = format!("{}/v2/assets", self.resolve_trading_base_url(config.paper));
            let query = [
                ("status", "active".to_string()),
                ("asset_class", "us_equity".to_string()),
            ];

            let payload: Vec<AlpacaAssetRaw> = self
                .get_json(&url, &query, &config, "assets", false)
                .await?;

            let mut instruments = Vec::new();
            let mut seen = HashSet::new();

            for raw in payload {
                if raw.status.as_deref() != Some("active") || raw.tradable != Some(true) {
                    continue;
                }
                if let Some(asset_class) = raw.class.as_deref()
                    && asset_class != "us_equity"
                {
                    continue;
                }
                let (Some(exchange), Some(symbol)) =
                    (raw.exchange.as_deref(), raw.symbol.as_deref())
                else {
                    continue;
                };

                let Some(parsed) = parse_instrument_id(&format!("{exchange}:{symbol}")) else {
                    continue;
                };
                if !is_alpaca_instrument(&parsed) {
                    continue;
                }
                if !seen.insert(parsed.id.clone()) {
                    continue;
                }

                let display_name = raw
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(&parsed.symbol)
                    .to_string();

                instruments.push(Instrument {
                    id: parsed.id,
                    provider: DataProvider::Alpaca,
                    asset_class: AssetClass::UsEquity,
                    exchange: parsed.exchange,
                    symbol: parsed.symbol.clone(),
                    display_name,
                    base: None,
                    quote: None,
                    wire_symbol: parsed.symbol,
                    price_decimals: 2,
                    volume_decimals: 0,
                });
            }

            Ok(instruments)
        })
    }

    fn fetch_bars(
        &self,
        config: &AlpacaRuntimeConfig,
        symbol: String,
        timeframe: Timeframe,
        since: Option<i64>,
    ) -> BoxFuture<'_, Result<Vec<Candle>, AlpacaApiError>> {
        let config = config.clone();
        Box::pin(async move {
            let now_ms = (self.now_ms)();
            let end_ms = match config.feed {
                AlpacaFeed::DelayedSip => now_ms - DELAYED_SIP_SAFETY_MARGIN_MS,
                AlpacaFeed::Sip | AlpacaFeed::Iex => now_ms,
            };
            let start_ms = match since {
                Some(since_seconds) => since_seconds.saturating_mul(1_000).min(end_ms),
                None => end_ms - initial_lookback_ms(timeframe),
            };

            let start_iso = format_unix_seconds_rfc3339(start_ms.div_euclid(1_000));
            let end_iso = format_unix_seconds_rfc3339(end_ms.div_euclid(1_000));
            let url = format!("{}/v2/stocks/bars", self.resolve_data_base_url());
            let rest_feed = config.feed.rest_feed().to_string();
            let tf_param = alpaca_timeframe_param(timeframe).to_string();

            let mut candles = Vec::new();
            let mut page_token: Option<String> = None;
            let mut page_count = 0usize;

            loop {
                let mut query = vec![
                    ("symbols", symbol.clone()),
                    ("timeframe", tf_param.clone()),
                    ("adjustment", "split".to_string()),
                    ("feed", rest_feed.clone()),
                    ("sort", "asc".to_string()),
                    ("limit", "10000".to_string()),
                    ("start", start_iso.clone()),
                    ("end", end_iso.clone()),
                ];
                if let Some(ref token) = page_token {
                    query.push(("page_token", token.clone()));
                }

                let payload: AlpacaBarsPayload =
                    self.get_json(&url, &query, &config, "bars", true).await?;

                if let Some(raw_bars) = payload.bars.and_then(|mut map| map.remove(&symbol)) {
                    for bar in raw_bars {
                        let Some(open_time) = parse_rfc3339_to_unix_seconds(&bar.t) else {
                            continue;
                        };
                        if !is_within_us_regular_trading_hours(open_time, timeframe) {
                            continue;
                        }
                        let candle = Candle {
                            open_time,
                            open: bar.o,
                            high: bar.h,
                            low: bar.l,
                            close: bar.c,
                            volume: bar.v,
                            is_closed: get_bar_close_time_ms(open_time, timeframe) <= end_ms,
                        };
                        if !candle.has_finite_numbers() {
                            return Err(AlpacaApiError::ProviderFailure(
                                "Alpaca bars response contained non-finite numeric values."
                                    .to_string(),
                            ));
                        }
                        candles.push(candle);
                    }
                }

                page_token = payload
                    .next_page_token
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty());
                page_count += 1;

                if page_token.is_none() || page_count >= MAX_BARS_PAGES {
                    break;
                }
            }

            Ok(candles)
        })
    }
}

#[derive(Debug, Deserialize)]
struct AlpacaAssetRaw {
    class: Option<String>,
    exchange: Option<String>,
    symbol: Option<String>,
    name: Option<String>,
    status: Option<String>,
    tradable: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct AlpacaRawBar {
    t: String,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: f64,
}

#[derive(Debug, Deserialize)]
struct AlpacaBarsPayload {
    bars: Option<HashMap<String, Vec<AlpacaRawBar>>>,
    next_page_token: Option<String>,
}

fn next_utc_month_start_seconds(open_time_seconds: i64) -> i64 {
    let days = open_time_seconds.div_euclid(86_400);
    let (year, month, _day) = civil_from_days(days);
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    days_from_civil(next_year, next_month, 1) * 86_400
}

fn get_bar_close_time_ms(open_time_seconds: i64, timeframe: Timeframe) -> i64 {
    match timeframe {
        Timeframe::H1 => (open_time_seconds + 3_600) * 1_000,
        Timeframe::H4 => (open_time_seconds + 14_400) * 1_000,
        Timeframe::D1 => (open_time_seconds + 86_400) * 1_000,
        Timeframe::W1 => (open_time_seconds + 7 * 86_400) * 1_000,
        Timeframe::M1 => next_utc_month_start_seconds(open_time_seconds) * 1_000,
    }
}

/// Returns whether a Unix timestamp in seconds falls within US Eastern Daylight Time (EDT, UTC-4).
/// Uses the post-2007 US DST rule: 2nd Sunday in March at 07:00 UTC (02:00 EST)
/// to 1st Sunday in November at 06:00 UTC (02:00 EDT).
pub(crate) fn is_us_eastern_dst(unix_seconds: i64) -> bool {
    let days = unix_seconds.div_euclid(86_400);
    let (year, _, _) = civil_from_days(days);

    // 1970-01-01 was Thursday (day-of-week 4 where 0 = Sun, 1 = Mon, ..., 6 = Sat).
    let march_1_days = days_from_civil(year, 3, 1);
    let march_1_dow = (march_1_days + 4).rem_euclid(7);
    let days_to_first_sun_march = (7 - march_1_dow) % 7;
    let second_sunday_march_days = march_1_days + days_to_first_sun_march + 7;
    let dst_start_utc = second_sunday_march_days * 86_400 + 7 * 3_600;

    let nov_1_days = days_from_civil(year, 11, 1);
    let nov_1_dow = (nov_1_days + 4).rem_euclid(7);
    let days_to_first_sun_nov = (7 - nov_1_dow) % 7;
    let first_sunday_nov_days = nov_1_days + days_to_first_sun_nov;
    let dst_end_utc = first_sunday_nov_days * 86_400 + 6 * 3_600;

    unix_seconds >= dst_start_utc && unix_seconds < dst_end_utc
}

/// Filters `1H` and `4H` Stock bars to US Regular Trading Hours (09:30-16:00 `America/New_York`, Mon-Fri).
pub fn is_within_us_regular_trading_hours(open_time_seconds: i64, timeframe: Timeframe) -> bool {
    let duration_minutes = match timeframe {
        Timeframe::H1 => 60,
        Timeframe::H4 => 240,
        Timeframe::D1 | Timeframe::W1 | Timeframe::M1 => return true,
    };

    let offset_seconds = if is_us_eastern_dst(open_time_seconds) {
        -4 * 3_600
    } else {
        -5 * 3_600
    };
    let local_seconds = open_time_seconds + offset_seconds;
    let local_days = local_seconds.div_euclid(86_400);
    let local_dow = (local_days + 4).rem_euclid(7); // 0 = Sun, 6 = Sat
    if local_dow == 0 || local_dow == 6 {
        return false;
    }

    let seconds_of_day = local_seconds.rem_euclid(86_400);
    let start_minutes = seconds_of_day / 60;
    let end_minutes = start_minutes + duration_minutes;
    end_minutes > RTH_OPEN_MINUTES && start_minutes < RTH_CLOSE_MINUTES
}

/// Parses an RFC 3339 timestamp (`YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)`) into Unix seconds.
pub fn parse_rfc3339_to_unix_seconds(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 20 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }

    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: i64 = s[11..13].parse().ok()?;
    let minute: i64 = s[14..16].parse().ok()?;
    let second: i64 = s[17..19].parse().ok()?;

    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=59).contains(&second)
    {
        return None;
    }

    let mut rest = &s[19..];
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len == 0 {
            return None;
        }
        rest = &after_dot[digits_len..];
    }

    let offset_seconds: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && rest.as_bytes()[3] == b':' {
        let sign = match rest.as_bytes()[0] {
            b'+' => 1_i64,
            b'-' => -1_i64,
            _ => return None,
        };
        let off_h: i64 = rest[1..3].parse().ok()?;
        let off_m: i64 = rest[4..6].parse().ok()?;
        if !(0..=23).contains(&off_h) || !(0..=59).contains(&off_m) {
            return None;
        }
        sign * (off_h * 3_600 + off_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3_600 + minute * 60 + second - offset_seconds)
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn spawn_fake_alpaca(
        responses: Vec<(u16, String)>,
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

    fn runtime_config(feed: AlpacaFeed, paper: bool) -> AlpacaRuntimeConfig {
        AlpacaRuntimeConfig {
            key_id: "PK_TEST_123".to_string(),
            secret_key: "SK_SECRET_456".to_string(),
            feed,
            paper,
        }
    }

    #[test]
    fn parses_rfc3339_timestamps_with_utc_fractional_and_offsets() {
        assert_eq!(
            parse_rfc3339_to_unix_seconds("2024-05-01T14:00:00Z"),
            Some(1_714_572_000)
        );
        assert_eq!(
            parse_rfc3339_to_unix_seconds("2024-05-01T14:00:00.123Z"),
            Some(1_714_572_000)
        );
        assert_eq!(
            parse_rfc3339_to_unix_seconds("2024-05-01T10:00:00-04:00"),
            Some(1_714_572_000)
        );
        assert_eq!(parse_rfc3339_to_unix_seconds("not-a-timestamp"), None);
    }

    #[tokio::test]
    async fn fetches_and_normalizes_active_tradable_us_equity_assets() {
        let body = r#"[
            {"id":"1","class":"us_equity","exchange":"NASDAQ","symbol":"AAPL","name":"Apple Inc. Common Stock","status":"active","tradable":true},
            {"id":"2","class":"us_equity","exchange":"NYSE","symbol":"BRK.B","name":"Berkshire Hathaway Inc.","status":"active","tradable":true},
            {"id":"3","class":"us_equity","exchange":"ARCA","symbol":"SPY","name":"SPDR S&P 500 ETF Trust","status":"active","tradable":true},
            {"id":"4","class":"us_equity","exchange":"NASDAQ","symbol":"DEAD","name":"Inactive Co","status":"inactive","tradable":true},
            {"id":"5","class":"us_equity","exchange":"NYSE","symbol":"NOTRAD","name":"Non-tradable Co","status":"active","tradable":false},
            {"id":"6","class":"crypto","exchange":"CRYPTO","symbol":"BTC/USD","name":"Bitcoin","status":"active","tradable":true},
            {"id":"7","class":"us_equity","exchange":"UNKNOWN_EXCH","symbol":"UNSUP","name":"Unsupported","status":"active","tradable":true}
        ]"#;

        let (base_url, server) = spawn_fake_alpaca(vec![(200, body.to_string())]).await;
        let client = AlpacaRestClient::new(Some(base_url));
        let instruments = client
            .fetch_assets(&runtime_config(AlpacaFeed::DelayedSip, true))
            .await
            .unwrap();

        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("GET /v2/assets?status=active&asset_class=us_equity "));
        assert!(requests[0].contains("apca-api-key-id: PK_TEST_123"));
        assert!(requests[0].contains("apca-api-secret-key: SK_SECRET_456"));

        assert_eq!(
            instruments
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            vec!["NASDAQ:AAPL", "NYSE:BRK.B", "ARCA:SPY"]
        );
        assert_eq!(instruments[0].provider, DataProvider::Alpaca);
        assert_eq!(instruments[0].asset_class, AssetClass::UsEquity);
        assert_eq!(instruments[0].display_name, "Apple Inc. Common Stock");
        assert_eq!(instruments[0].price_decimals, 2);
        assert_eq!(instruments[0].volume_decimals, 0);
        assert_eq!(instruments[1].wire_symbol, "BRK.B");
    }

    #[tokio::test]
    async fn requests_native_timeframes_split_adjustment_and_delayed_sip_16m_cutoff() {
        // 2024-06-10T18:00:00Z = 1_718_042_400
        let now_ms = 1_718_042_400_000_i64;
        // 16m earlier = 2024-06-10T17:44:00Z
        let bar_body = r#"{"bars":{"BRK.B":[{"t":"2024-05-01T14:00:00Z","o":400.1,"h":405.5,"l":398.2,"c":403.75,"v":1234567}]},"next_page_token":null}"#;

        let (base_url, server) = spawn_fake_alpaca(vec![
            (200, bar_body.to_string()),
            (200, bar_body.to_string()),
            (200, bar_body.to_string()),
            (200, bar_body.to_string()),
            (200, bar_body.to_string()),
        ])
        .await;
        let client = AlpacaRestClient::with_clock(Some(base_url), Arc::new(move || now_ms));

        let delayed_1m = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::DelayedSip, true),
                "BRK.B".to_string(),
                Timeframe::M1,
                None,
            )
            .await
            .unwrap();
        assert_eq!(delayed_1m.len(), 1);
        assert!(delayed_1m[0].is_closed);

        let _sip_4h = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::Sip, false),
                "BRK.B".to_string(),
                Timeframe::H4,
                None,
            )
            .await
            .unwrap();

        let _iex_1d = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::Iex, true),
                "BRK.B".to_string(),
                Timeframe::D1,
                Some(1_717_732_800),
            )
            .await
            .unwrap();

        let _delayed_1h = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::DelayedSip, true),
                "BRK.B".to_string(),
                Timeframe::H1,
                None,
            )
            .await
            .unwrap();

        let _delayed_1w = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::DelayedSip, true),
                "BRK.B".to_string(),
                Timeframe::W1,
                None,
            )
            .await
            .unwrap();

        let requests = server.await.unwrap();
        // delayed_sip -> feed=sip, end=now-16m, timeframe=1Month, adjustment=split
        assert!(requests[0].contains("symbols=BRK.B"));
        assert!(requests[0].contains("timeframe=1Month"));
        assert!(requests[0].contains("adjustment=split"));
        assert!(requests[0].contains("feed=sip"));
        assert!(requests[0].contains("end=2024-06-10T17%3A44%3A00Z"));

        // sip -> feed=sip, end=now (no 16m clamp), timeframe=4Hour, 1y lookback
        assert!(requests[1].contains("timeframe=4Hour"));
        assert!(requests[1].contains("feed=sip"));
        assert!(requests[1].contains("end=2024-06-10T18%3A00%3A00Z"));
        assert!(requests[1].contains("start=2023-06-11T18%3A00%3A00Z"));

        // iex with since -> feed=iex, start=since, timeframe=1Day
        assert!(requests[2].contains("timeframe=1Day"));
        assert!(requests[2].contains("feed=iex"));
        assert!(requests[2].contains("start=2024-06-07T04%3A00%3A00Z"));
        assert!(requests[2].contains("end=2024-06-10T18%3A00%3A00Z"));

        // 1H -> timeframe=1Hour, 130d lookback
        assert!(requests[3].contains("timeframe=1Hour"));
        assert!(requests[3].contains("start=2024-02-01T17%3A44%3A00Z"));

        // 1W -> timeframe=1Week, 10y lookback
        assert!(requests[4].contains("timeframe=1Week"));
        assert!(requests[4].contains("start=2014-06-13T17%3A44%3A00Z"));
    }

    #[tokio::test]
    async fn filters_1h_and_4h_bars_to_us_rth_across_est_and_edt_and_keeps_1d() {
        let now_ms = 1_722_535_200_000_i64; // 2024-08-01T18:00:00Z
        let hourly_body = r#"{"bars":{"AAPL":[
            {"t":"2024-01-16T13:00:00Z","o":180,"h":181,"l":179,"c":180,"v":1000},
            {"t":"2024-01-16T14:00:00Z","o":181,"h":182,"l":180,"c":181,"v":1000},
            {"t":"2024-01-16T20:00:00Z","o":182,"h":183,"l":181,"c":182,"v":1000},
            {"t":"2024-01-16T21:00:00Z","o":183,"h":184,"l":182,"c":183,"v":1000},
            {"t":"2024-07-16T12:00:00Z","o":220,"h":221,"l":219,"c":220,"v":1000},
            {"t":"2024-07-16T13:00:00Z","o":221,"h":222,"l":220,"c":221,"v":1000},
            {"t":"2024-07-16T19:00:00Z","o":222,"h":223,"l":221,"c":222,"v":1000},
            {"t":"2024-07-16T20:00:00Z","o":223,"h":224,"l":222,"c":223,"v":1000},
            {"t":"2024-07-13T14:00:00Z","o":224,"h":225,"l":223,"c":224,"v":1000}
        ]},"next_page_token":null}"#;
        let four_hour_body = r#"{"bars":{"AAPL":[
            {"t":"2024-07-16T08:00:00Z","o":219,"h":220,"l":218,"c":219,"v":1000},
            {"t":"2024-07-16T12:00:00Z","o":220,"h":221,"l":219,"c":220,"v":1000},
            {"t":"2024-07-16T16:00:00Z","o":221,"h":222,"l":220,"c":221,"v":1000},
            {"t":"2024-07-16T20:00:00Z","o":222,"h":223,"l":221,"c":222,"v":1000}
        ]},"next_page_token":null}"#;
        let daily_body = r#"{"bars":{"AAPL":[
            {"t":"2024-07-16T04:00:00Z","o":225,"h":226,"l":224,"c":225,"v":1000}
        ]},"next_page_token":null}"#;

        let (base_url, _server) = spawn_fake_alpaca(vec![
            (200, hourly_body.to_string()),
            (200, four_hour_body.to_string()),
            (200, daily_body.to_string()),
        ])
        .await;
        let client = AlpacaRestClient::with_clock(Some(base_url), Arc::new(move || now_ms));
        let cfg = runtime_config(AlpacaFeed::DelayedSip, true);

        let h1 = client
            .fetch_bars(&cfg, "AAPL".to_string(), Timeframe::H1, None)
            .await
            .unwrap();
        assert_eq!(
            h1.iter()
                .map(|c| format_unix_seconds_rfc3339(c.open_time))
                .collect::<Vec<_>>(),
            vec![
                "2024-01-16T14:00:00Z",
                "2024-01-16T20:00:00Z",
                "2024-07-16T13:00:00Z",
                "2024-07-16T19:00:00Z",
            ]
        );

        let h4 = client
            .fetch_bars(&cfg, "AAPL".to_string(), Timeframe::H4, None)
            .await
            .unwrap();
        assert_eq!(
            h4.iter()
                .map(|c| format_unix_seconds_rfc3339(c.open_time))
                .collect::<Vec<_>>(),
            vec!["2024-07-16T12:00:00Z", "2024-07-16T16:00:00Z"]
        );

        let d1 = client
            .fetch_bars(&cfg, "AAPL".to_string(), Timeframe::D1, None)
            .await
            .unwrap();
        assert_eq!(d1.len(), 1);
    }

    #[tokio::test]
    async fn paginates_via_next_page_token_and_marks_in_progress_bar_as_forming() {
        // 2024-06-10T16:30:00Z -> delayed_sip end = 16:14:00Z
        let now_ms = 1_718_037_000_000_i64;
        let page1 = r#"{"bars":{"AAPL":[
            {"t":"2024-06-10T14:00:00Z","o":190,"h":192,"l":189,"c":191,"v":500000},
            {"t":"2024-06-10T15:00:00Z","o":191,"h":193,"l":190,"c":192,"v":600000}
        ]},"next_page_token":"TOKEN_PAGE_2"}"#;
        let page2 = r#"{"bars":{"AAPL":[
            {"t":"2024-06-10T16:00:00Z","o":192,"h":194,"l":191.5,"c":193.25,"v":250000}
        ]},"next_page_token":null}"#;

        let (base_url, server) =
            spawn_fake_alpaca(vec![(200, page1.to_string()), (200, page2.to_string())]).await;
        let client = AlpacaRestClient::with_clock(Some(base_url), Arc::new(move || now_ms));

        let candles = client
            .fetch_bars(
                &runtime_config(AlpacaFeed::DelayedSip, true),
                "AAPL".to_string(),
                Timeframe::H1,
                None,
            )
            .await
            .unwrap();

        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 2);
        assert!(!requests[0].contains("page_token="));
        assert!(requests[1].contains("page_token=TOKEN_PAGE_2"));

        assert_eq!(candles.len(), 3);
        assert_eq!(
            candles.iter().map(|c| c.close).collect::<Vec<_>>(),
            vec![191.0, 192.0, 193.25]
        );
        assert_eq!(
            candles.iter().map(|c| c.is_closed).collect::<Vec<_>>(),
            vec![true, true, false]
        );
    }

    #[tokio::test]
    async fn maps_auth_feed_and_rate_limit_errors_without_leaking_secrets() {
        let (base_url, _server) = spawn_fake_alpaca(vec![
            (401, r#"{"message":"bad key PK_TEST_123"}"#.to_string()),
            (403, r#"{"message":"sip not allowed"}"#.to_string()),
            (429, r#"{"message":"too many requests"}"#.to_string()),
        ])
        .await;
        let client = AlpacaRestClient::new(Some(base_url));
        let cfg = runtime_config(AlpacaFeed::Sip, false);

        let err_auth = client.fetch_assets(&cfg).await.unwrap_err();
        assert_eq!(err_auth, AlpacaApiError::AuthenticationFailed);
        let ipc_auth = IpcError::from(err_auth);
        assert_eq!(ipc_auth.code, IpcErrorCode::ProviderAuthenticationFailed);
        assert!(!ipc_auth.message.contains("PK_TEST_123"));
        assert!(!ipc_auth.message.contains("SK_SECRET_456"));

        let err_feed = client
            .fetch_bars(&cfg, "AAPL".to_string(), Timeframe::D1, None)
            .await
            .unwrap_err();
        assert_eq!(
            err_feed,
            AlpacaApiError::FeedAccessDenied {
                feed: AlpacaFeed::Sip
            }
        );
        assert_eq!(
            IpcError::from(err_feed).code,
            IpcErrorCode::ProviderFeedAccessDenied
        );

        let err_rate = client
            .fetch_bars(&cfg, "AAPL".to_string(), Timeframe::D1, None)
            .await
            .unwrap_err();
        assert_eq!(
            err_rate,
            AlpacaApiError::RateLimited {
                endpoint: "bars".to_string()
            }
        );
        let ipc_rate = IpcError::from(err_rate);
        assert_eq!(ipc_rate.code, IpcErrorCode::ProviderFailure);
        assert!(ipc_rate.message.contains("429"));
    }
}
