use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::Client;
use serde_json::Value;
use tokio::sync::watch;

use crate::live::ConnectionStatus;
use crate::market::{days_from_civil, now_millis};
use crate::provider_settings::validator::{
    ALPACA_LIVE_TRADING_BASE_URL, ALPACA_PAPER_TRADING_BASE_URL,
};
use crate::provider_settings::{AlpacaFeed, AlpacaRuntimeConfig};
use crate::providers::alpaca::AlpacaApiError;

pub const DEFAULT_CLOCK_SAFETY_TTL_MS: i64 = 60_000;
const CLOCK_REQUEST_TIMEOUT_SECONDS: u64 = 15;

pub type ClockFuture<'a> =
    Pin<Box<dyn Future<Output = Result<AlpacaClockSnapshot, AlpacaApiError>> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlpacaClockSnapshot {
    pub is_open: bool,
    pub timestamp_ms: i64,
    pub next_open_ms: i64,
    pub next_close_ms: i64,
}

pub const fn resolve_alpaca_market_status(is_open: bool, feed: AlpacaFeed) -> ConnectionStatus {
    if !is_open {
        return ConnectionStatus::MarketClosed;
    }
    match feed {
        AlpacaFeed::DelayedSip => ConnectionStatus::Delayed,
        AlpacaFeed::Sip | AlpacaFeed::Iex => ConnectionStatus::Live,
    }
}

pub trait AlpacaMarketClock: Send + Sync {
    fn get_clock(&self, config: &AlpacaRuntimeConfig) -> ClockFuture<'_>;
    fn clear_cache(&self);
}

/// Parses an RFC 3339 timestamp (`YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)`) into Unix milliseconds.
pub fn parse_rfc3339_to_unix_millis(raw: &str) -> Option<i64> {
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
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len == 0 {
            return None;
        }
        let frac = &after_dot[..digits_len];
        let mut scale = 100_i64;
        for b in frac.bytes().take(3) {
            millis += i64::from(b - b'0') * scale;
            scale /= 10;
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
    let unix_seconds = days * 86_400 + hour * 3_600 + minute * 60 + second - offset_seconds;
    Some(unix_seconds * 1_000 + millis)
}

fn parse_timestamp_ms(
    obj: &serde_json::Map<String, Value>,
    field: &str,
) -> Result<i64, AlpacaApiError> {
    let Some(raw) = obj.get(field).and_then(Value::as_str) else {
        return Err(AlpacaApiError::ProviderFailure(format!(
            "Malformed Alpaca /v2/clock response: missing {field}"
        )));
    };
    parse_rfc3339_to_unix_millis(raw).ok_or_else(|| {
        AlpacaApiError::ProviderFailure(format!(
            "Malformed Alpaca /v2/clock response: invalid {field}"
        ))
    })
}

pub fn parse_clock_response(raw: &Value) -> Result<AlpacaClockSnapshot, AlpacaApiError> {
    let Some(obj) = raw.as_object() else {
        return Err(AlpacaApiError::ProviderFailure(
            "Malformed Alpaca /v2/clock response: missing is_open".to_string(),
        ));
    };
    let Some(is_open) = obj.get("is_open").and_then(Value::as_bool) else {
        return Err(AlpacaApiError::ProviderFailure(
            "Malformed Alpaca /v2/clock response: missing is_open".to_string(),
        ));
    };
    Ok(AlpacaClockSnapshot {
        is_open,
        timestamp_ms: parse_timestamp_ms(obj, "timestamp")?,
        next_open_ms: parse_timestamp_ms(obj, "next_open")?,
        next_close_ms: parse_timestamp_ms(obj, "next_close")?,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ClockCacheKey {
    paper: bool,
    key_id: String,
}

#[derive(Debug, Clone, Copy)]
struct CachedClock {
    snapshot: AlpacaClockSnapshot,
    expires_at_ms: i64,
}

type InFlightResult = Option<Result<AlpacaClockSnapshot, AlpacaApiError>>;

#[derive(Default)]
struct ClockCacheState {
    cached: Option<(ClockCacheKey, CachedClock)>,
    in_flight: Option<(ClockCacheKey, watch::Receiver<InFlightResult>)>,
}

/// HTTP-backed Alpaca `/v2/clock` client with transition-bounded caching, safety TTL fallback,
/// and concurrent request coalescing. Never caches failed requests.
#[derive(Clone)]
pub struct HttpAlpacaMarketClock {
    client: Client,
    base_url_override: Option<String>,
    now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
    safety_ttl_ms: i64,
    state: Arc<Mutex<ClockCacheState>>,
}

impl fmt::Debug for HttpAlpacaMarketClock {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpAlpacaMarketClock")
            .field("has_base_url_override", &self.base_url_override.is_some())
            .field("safety_ttl_ms", &self.safety_ttl_ms)
            .finish()
    }
}

impl HttpAlpacaMarketClock {
    pub fn new(base_url_override: Option<String>) -> Self {
        Self::with_options(
            base_url_override,
            Arc::new(now_millis),
            DEFAULT_CLOCK_SAFETY_TTL_MS,
        )
    }

    pub fn with_options(
        base_url_override: Option<String>,
        now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
        safety_ttl_ms: i64,
    ) -> Self {
        let normalized_override = base_url_override
            .map(|url| url.trim().trim_end_matches('/').to_string())
            .filter(|url| !url.is_empty());

        let client = Client::builder()
            .timeout(Duration::from_secs(CLOCK_REQUEST_TIMEOUT_SECONDS))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            client,
            base_url_override: normalized_override,
            now_ms,
            safety_ttl_ms,
            state: Arc::new(Mutex::new(ClockCacheState::default())),
        }
    }

    fn clock_url(&self, config: &AlpacaRuntimeConfig) -> String {
        let base = self
            .base_url_override
            .as_deref()
            .unwrap_or(if config.paper {
                ALPACA_PAPER_TRADING_BASE_URL
            } else {
                ALPACA_LIVE_TRADING_BASE_URL
            });
        format!("{base}/v2/clock")
    }

    async fn fetch_clock(
        &self,
        config: &AlpacaRuntimeConfig,
    ) -> Result<AlpacaClockSnapshot, AlpacaApiError> {
        let url = self.clock_url(config);
        let response = self
            .client
            .get(&url)
            .header("APCA-API-KEY-ID", &config.key_id)
            .header("APCA-API-SECRET-KEY", &config.secret_key)
            .send()
            .await
            .map_err(|_| {
                AlpacaApiError::ProviderFailure(
                    "Unable to reach Alpaca /v2/clock. Check your network connection.".to_string(),
                )
            })?;

        let status = response.status().as_u16();
        if status == 401 || status == 403 {
            return Err(AlpacaApiError::AuthenticationFailed);
        }
        if status == 429 {
            return Err(AlpacaApiError::RateLimited {
                endpoint: "/v2/clock".to_string(),
            });
        }
        if !(200..300).contains(&status) {
            return Err(AlpacaApiError::HttpStatus {
                endpoint: "/v2/clock".to_string(),
                status,
            });
        }

        let body: Value = response.json().await.map_err(|_| {
            AlpacaApiError::ProviderFailure(
                "Malformed Alpaca /v2/clock response: invalid JSON.".to_string(),
            )
        })?;
        parse_clock_response(&body)
    }
}

impl AlpacaMarketClock for HttpAlpacaMarketClock {
    fn get_clock(&self, config: &AlpacaRuntimeConfig) -> ClockFuture<'_> {
        let config = config.clone();
        Box::pin(async move {
            let key = ClockCacheKey {
                paper: config.paper,
                key_id: config.key_id.clone(),
            };

            let waiter_or_leader = {
                let mut guard = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let current_ms = (self.now_ms)();
                if let Some((cached_key, cached)) = &guard.cached
                    && *cached_key == key
                    && current_ms < cached.expires_at_ms
                {
                    return Ok(cached.snapshot);
                }
                if let Some((in_flight_key, rx)) = &guard.in_flight
                    && *in_flight_key == key
                {
                    Err(rx.clone())
                } else {
                    let (tx, rx) = watch::channel(None);
                    guard.in_flight = Some((key.clone(), rx));
                    Ok(tx)
                }
            };

            match waiter_or_leader {
                Err(mut rx) => loop {
                    if let Some(result) = rx.borrow().clone() {
                        return result;
                    }
                    if rx.changed().await.is_err() {
                        return Err(AlpacaApiError::ProviderFailure(
                            "Alpaca /v2/clock request was cancelled.".to_string(),
                        ));
                    }
                },
                Ok(tx) => {
                    let result = self.fetch_clock(&config).await;
                    {
                        let mut guard = self
                            .state
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        if guard
                            .in_flight
                            .as_ref()
                            .is_some_and(|(in_flight_key, _)| *in_flight_key == key)
                        {
                            guard.in_flight = None;
                        }
                        if let Ok(snapshot) = result {
                            let fetched_at_ms = (self.now_ms)();
                            let next_transition_ms = if snapshot.is_open {
                                snapshot.next_close_ms
                            } else {
                                snapshot.next_open_ms
                            };
                            let expires_at_ms = if next_transition_ms > fetched_at_ms {
                                next_transition_ms
                            } else {
                                fetched_at_ms + self.safety_ttl_ms
                            };
                            guard.cached = Some((
                                key,
                                CachedClock {
                                    snapshot,
                                    expires_at_ms,
                                },
                            ));
                        }
                    }
                    let _ = tx.send(Some(result.clone()));
                    result
                }
            }
        })
    }

    fn clear_cache(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.cached = None;
        guard.in_flight = None;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};

    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::Notify;

    use super::*;

    fn test_config(paper: bool, feed: AlpacaFeed) -> AlpacaRuntimeConfig {
        AlpacaRuntimeConfig {
            key_id: "PKTEST".to_string(),
            secret_key: "SECRET".to_string(),
            feed,
            paper,
        }
    }

    async fn spawn_clock_server(
        responses: Vec<(u16, String)>,
        gate: Option<Arc<Notify>>,
    ) -> (String, Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let calls_for_task = Arc::clone(&calls);
        let requests_for_task = Arc::clone(&requests);

        tokio::spawn(async move {
            let mut idx = 0;
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                requests_for_task.lock().unwrap().push(req);
                calls_for_task.fetch_add(1, Ordering::SeqCst);

                if let Some(g) = &gate {
                    g.notified().await;
                }

                let (status, body) = responses
                    .get(idx)
                    .cloned()
                    .unwrap_or_else(|| (500, r#"{"message":"no more responses"}"#.to_string()));
                idx += 1;
                let response = format!(
                    "HTTP/1.1 {status} OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });

        (format!("http://{addr}"), calls, requests)
    }

    #[tokio::test]
    async fn caches_until_next_close_when_open_and_refetches_at_boundary() {
        let now_ms = Arc::new(AtomicI64::new(
            parse_rfc3339_to_unix_millis("2025-07-03T15:00:00Z").unwrap(),
        ));
        let (base_url, calls, requests) = spawn_clock_server(
            vec![
                (
                    200,
                    json!({
                        "timestamp": "2025-07-03T11:00:00-04:00",
                        "is_open": true,
                        "next_open": "2025-07-07T09:30:00-04:00",
                        "next_close": "2025-07-03T13:00:00-04:00"
                    })
                    .to_string(),
                ),
                (
                    200,
                    json!({
                        "timestamp": "2025-07-03T13:00:00-04:00",
                        "is_open": false,
                        "next_open": "2025-07-07T09:30:00-04:00",
                        "next_close": "2025-07-07T16:00:00-04:00"
                    })
                    .to_string(),
                ),
            ],
            None,
        )
        .await;

        let now_reader = Arc::clone(&now_ms);
        let clock = HttpAlpacaMarketClock::with_options(
            Some(base_url),
            Arc::new(move || now_reader.load(Ordering::SeqCst)),
            DEFAULT_CLOCK_SAFETY_TTL_MS,
        );
        let cfg = test_config(true, AlpacaFeed::DelayedSip);

        let first = clock.get_clock(&cfg).await.unwrap();
        assert_eq!(
            first,
            AlpacaClockSnapshot {
                is_open: true,
                timestamp_ms: parse_rfc3339_to_unix_millis("2025-07-03T11:00:00-04:00").unwrap(),
                next_open_ms: parse_rfc3339_to_unix_millis("2025-07-07T09:30:00-04:00").unwrap(),
                next_close_ms: parse_rfc3339_to_unix_millis("2025-07-03T13:00:00-04:00").unwrap(),
            }
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let req0 = requests.lock().unwrap()[0].to_ascii_lowercase();
        assert!(req0.contains("get /v2/clock "));
        assert!(req0.contains("apca-api-key-id: pktest"));
        assert!(req0.contains("apca-api-secret-key: secret"));

        // Still before early close (12:59:59 ET): served from cache
        now_ms.store(
            parse_rfc3339_to_unix_millis("2025-07-03T12:59:59-04:00").unwrap(),
            Ordering::SeqCst,
        );
        assert!(clock.get_clock(&cfg).await.unwrap().is_open);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // At early close boundary (13:00:00 ET): cache expired, re-fetches
        now_ms.store(
            parse_rfc3339_to_unix_millis("2025-07-03T13:00:00-04:00").unwrap(),
            Ordering::SeqCst,
        );
        assert!(!clock.get_clock(&cfg).await.unwrap().is_open);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn falls_back_to_safety_ttl_coalesces_concurrent_calls_and_never_caches_failures() {
        let now_ms = Arc::new(AtomicI64::new(
            parse_rfc3339_to_unix_millis("2025-01-21T16:00:05-05:00").unwrap(),
        ));
        let gate = Arc::new(Notify::new());
        let (base_url, calls, _) = spawn_clock_server(
            vec![
                (
                    200,
                    json!({
                        "timestamp": "2025-01-21T16:00:00-05:00",
                        "is_open": true,
                        "next_open": "2025-01-22T09:30:00-05:00",
                        "next_close": "2025-01-21T16:00:00-05:00"
                    })
                    .to_string(),
                ),
                (401, json!({ "message": "unauthorized" }).to_string()),
                (
                    200,
                    json!({
                        "timestamp": "2025-01-21T16:00:35-05:00",
                        "is_open": false,
                        "next_open": "2025-01-22T09:30:00-05:00",
                        "next_close": "2025-01-22T16:00:00-05:00"
                    })
                    .to_string(),
                ),
            ],
            Some(Arc::clone(&gate)),
        )
        .await;

        let now_reader = Arc::clone(&now_ms);
        let clock = Arc::new(HttpAlpacaMarketClock::with_options(
            Some(base_url),
            Arc::new(move || now_reader.load(Ordering::SeqCst)),
            30_000,
        ));
        let cfg = test_config(false, AlpacaFeed::Sip);

        // Coalesce two concurrent calls into one HTTP request
        let c1 = Arc::clone(&clock);
        let c2 = Arc::clone(&clock);
        let cfg1 = cfg.clone();
        let cfg2 = cfg.clone();
        let t1 = tokio::spawn(async move { c1.get_clock(&cfg1).await });
        let t2 = tokio::spawn(async move { c2.get_clock(&cfg2).await });

        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        gate.notify_one();

        let (r1, r2) = tokio::join!(t1, t2);
        assert_eq!(r1.unwrap().unwrap(), r2.unwrap().unwrap());

        // Within 30s safety TTL: cached
        now_ms.fetch_add(29_999, Ordering::SeqCst);
        assert!(clock.get_clock(&cfg).await.unwrap().is_open);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // At 30s safety TTL: 401 failure is NOT cached
        now_ms.fetch_add(1, Ordering::SeqCst);
        let err_fut = clock.get_clock(&cfg);
        gate.notify_one();
        assert_eq!(err_fut.await, Err(AlpacaApiError::AuthenticationFailed));
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // Immediate retry succeeds without waiting for TTL
        let ok_fut = clock.get_clock(&cfg);
        gate.notify_one();
        assert!(!ok_fut.await.unwrap().is_open);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn maps_market_status_and_paper_vs_live_clock_url() {
        assert_eq!(
            resolve_alpaca_market_status(false, AlpacaFeed::DelayedSip),
            ConnectionStatus::MarketClosed
        );
        assert_eq!(
            resolve_alpaca_market_status(false, AlpacaFeed::Sip),
            ConnectionStatus::MarketClosed
        );
        assert_eq!(
            resolve_alpaca_market_status(false, AlpacaFeed::Iex),
            ConnectionStatus::MarketClosed
        );
        assert_eq!(
            resolve_alpaca_market_status(true, AlpacaFeed::DelayedSip),
            ConnectionStatus::Delayed
        );
        assert_eq!(
            resolve_alpaca_market_status(true, AlpacaFeed::Sip),
            ConnectionStatus::Live
        );
        assert_eq!(
            resolve_alpaca_market_status(true, AlpacaFeed::Iex),
            ConnectionStatus::Live
        );

        let clock = HttpAlpacaMarketClock::new(None);
        assert_eq!(
            clock.clock_url(&test_config(true, AlpacaFeed::DelayedSip)),
            "https://paper-api.alpaca.markets/v2/clock"
        );
        assert_eq!(
            clock.clock_url(&test_config(false, AlpacaFeed::Sip)),
            "https://api.alpaca.markets/v2/clock"
        );
    }
}
