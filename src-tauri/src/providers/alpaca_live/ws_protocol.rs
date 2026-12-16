use serde_json::{Value, json};

use crate::provider_settings::AlpacaFeed;
use crate::providers::alpaca::parse_rfc3339_to_unix_seconds;

pub const ALPACA_WS_BASE_URL: &str = "wss://stream.data.alpaca.markets/v2";

/// Builds the Alpaca WebSocket stream URL for a feed, honoring an optional E2E/test base URL override.
pub fn get_alpaca_ws_url(feed: AlpacaFeed, base_url_override: Option<&str>) -> String {
    let base = base_url_override
        .map(str::trim)
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .unwrap_or(ALPACA_WS_BASE_URL);
    format!("{base}/{}", feed.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AlpacaWsBarKind {
    Bar,
    UpdatedBar,
    DailyBar,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AlpacaWsBar {
    pub kind: AlpacaWsBarKind,
    pub symbol: String,
    /// UTC open time in Unix seconds.
    pub open_time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubscriptionSnapshot {
    pub bars: Vec<String>,
    pub updated_bars: Vec<String>,
    pub daily_bars: Vec<String>,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlpacaWsControlMessage {
    Connected,
    Authenticated,
    Subscription(SubscriptionSnapshot),
    Error { code: i64, msg: String },
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedAlpacaWsMessages {
    pub bars: Vec<AlpacaWsBar>,
    pub controls: Vec<AlpacaWsControlMessage>,
}

fn is_complete_string_array(value: Option<&Value>) -> bool {
    let Some(Value::Array(items)) = value else {
        return false;
    };
    items.iter().all(Value::is_string)
}

fn to_string_vec(value: Option<&Value>) -> Vec<String> {
    let Some(Value::Array(items)) = value else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| item.as_str().map(str::to_string))
        .collect()
}

fn finite_f64(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    number.is_finite().then_some(number)
}

pub fn parse_alpaca_ws_messages(raw: &str) -> ParsedAlpacaWsMessages {
    let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(raw) else {
        return ParsedAlpacaWsMessages::default();
    };

    let mut bars = Vec::new();
    let mut controls = Vec::new();

    for entry in entries {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(tag) = obj.get("T").and_then(Value::as_str) else {
            continue;
        };

        match tag {
            "success" => match obj.get("msg").and_then(Value::as_str) {
                Some("connected") => controls.push(AlpacaWsControlMessage::Connected),
                Some("authenticated") => controls.push(AlpacaWsControlMessage::Authenticated),
                _ => {}
            },
            "subscription" => {
                let bars_val = obj.get("bars");
                let updated_val = obj.get("updatedBars");
                let daily_val = obj.get("dailyBars");
                let complete = is_complete_string_array(bars_val)
                    && is_complete_string_array(updated_val)
                    && is_complete_string_array(daily_val);
                controls.push(AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
                    bars: to_string_vec(bars_val),
                    updated_bars: to_string_vec(updated_val),
                    daily_bars: to_string_vec(daily_val),
                    complete,
                }));
            }
            "error" => {
                let code = obj
                    .get("code")
                    .and_then(|v| {
                        v.as_i64()
                            .or_else(|| v.as_f64().filter(|n| n.is_finite()).map(|n| n as i64))
                    })
                    .unwrap_or(0);
                let msg = obj
                    .get("msg")
                    .and_then(Value::as_str)
                    .unwrap_or("Alpaca WebSocket error")
                    .to_string();
                controls.push(AlpacaWsControlMessage::Error { code, msg });
            }
            "b" | "u" | "d" => {
                let kind = match tag {
                    "b" => AlpacaWsBarKind::Bar,
                    "u" => AlpacaWsBarKind::UpdatedBar,
                    "d" => AlpacaWsBarKind::DailyBar,
                    _ => unreachable!(),
                };
                let Some(symbol) = obj.get("S").and_then(Value::as_str) else {
                    continue;
                };
                let Some(timestamp_raw) = obj.get("t").and_then(Value::as_str) else {
                    continue;
                };
                let (Some(open), Some(high), Some(low), Some(close), Some(volume)) = (
                    finite_f64(obj.get("o")),
                    finite_f64(obj.get("h")),
                    finite_f64(obj.get("l")),
                    finite_f64(obj.get("c")),
                    finite_f64(obj.get("v")),
                ) else {
                    continue;
                };
                let Some(open_time) = parse_rfc3339_to_unix_seconds(timestamp_raw) else {
                    continue;
                };
                bars.push(AlpacaWsBar {
                    kind,
                    symbol: symbol.to_string(),
                    open_time,
                    open,
                    high,
                    low,
                    close,
                    volume,
                });
            }
            _ => {}
        }
    }

    ParsedAlpacaWsMessages { bars, controls }
}

pub fn build_auth_message(key_id: &str, secret_key: &str) -> String {
    json!({
        "action": "auth",
        "key": key_id,
        "secret": secret_key,
    })
    .to_string()
}

pub fn build_intraday_subscription_message(action: &str, symbol: &str) -> String {
    json!({
        "action": action,
        "bars": [symbol],
        "updatedBars": [symbol],
    })
    .to_string()
}

pub fn build_daily_subscription_message(action: &str, symbol: &str) -> String {
    json!({
        "action": action,
        "dailyBars": [symbol],
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_ws_url_for_each_feed_and_honors_override() {
        assert_eq!(
            get_alpaca_ws_url(AlpacaFeed::DelayedSip, None),
            "wss://stream.data.alpaca.markets/v2/delayed_sip"
        );
        assert_eq!(
            get_alpaca_ws_url(AlpacaFeed::Sip, None),
            "wss://stream.data.alpaca.markets/v2/sip"
        );
        assert_eq!(
            get_alpaca_ws_url(AlpacaFeed::Iex, None),
            "wss://stream.data.alpaca.markets/v2/iex"
        );
        assert_eq!(
            get_alpaca_ws_url(AlpacaFeed::DelayedSip, Some("ws://127.0.0.1:9999/v2/")),
            "ws://127.0.0.1:9999/v2/delayed_sip"
        );
    }

    #[test]
    fn parses_connected_authenticated_subscription_and_error_controls() {
        let raw = json!([
            { "T": "success", "msg": "connected" },
            { "T": "success", "msg": "authenticated" },
            {
                "T": "subscription",
                "bars": ["AAPL"],
                "updatedBars": ["AAPL"],
                "dailyBars": ["SPY"]
            },
            { "T": "error", "code": 405, "msg": "symbol limit exceeded" }
        ])
        .to_string();

        let parsed = parse_alpaca_ws_messages(&raw);
        assert!(parsed.bars.is_empty());
        assert_eq!(
            parsed.controls,
            vec![
                AlpacaWsControlMessage::Connected,
                AlpacaWsControlMessage::Authenticated,
                AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
                    bars: vec!["AAPL".to_string()],
                    updated_bars: vec!["AAPL".to_string()],
                    daily_bars: vec!["SPY".to_string()],
                    complete: true,
                }),
                AlpacaWsControlMessage::Error {
                    code: 405,
                    msg: "symbol limit exceeded".to_string(),
                },
            ]
        );
    }

    #[test]
    fn marks_subscription_snapshots_incomplete_when_any_stream_is_missing_or_non_string() {
        let missing_stream = json!([
            { "T": "subscription", "dailyBars": ["MSFT"] }
        ])
        .to_string();
        let parsed_missing = parse_alpaca_ws_messages(&missing_stream);
        assert_eq!(
            parsed_missing.controls,
            vec![AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
                bars: vec![],
                updated_bars: vec![],
                daily_bars: vec!["MSFT".to_string()],
                complete: false,
            })]
        );

        let null_stream = json!([
            { "T": "subscription", "bars": [], "updatedBars": null, "dailyBars": ["MSFT"] }
        ])
        .to_string();
        let parsed_null = parse_alpaca_ws_messages(&null_stream);
        assert!(matches!(
            parsed_null.controls.as_slice(),
            [AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
                complete: false,
                ..
            })]
        ));

        let non_string_element = json!([
            { "T": "subscription", "bars": [123], "updatedBars": [], "dailyBars": [] }
        ])
        .to_string();
        let parsed_elem = parse_alpaca_ws_messages(&non_string_element);
        assert!(matches!(
            parsed_elem.controls.as_slice(),
            [AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
                complete: false,
                ..
            })]
        ));
    }

    #[test]
    fn parses_minute_updated_and_daily_bars_while_ignoring_malformed_entries() {
        let raw = json!([
            {
                "T": "b",
                "S": "AAPL",
                "o": 190.1,
                "h": 191.2,
                "l": 189.9,
                "c": 190.8,
                "v": 12000,
                "t": "2025-01-21T15:01:00Z"
            },
            {
                "T": "u",
                "S": "AAPL",
                "o": 190.1,
                "h": 191.5,
                "l": 189.9,
                "c": 191.0,
                "v": 13500,
                "t": "2025-01-21T15:01:00Z"
            },
            {
                "T": "d",
                "S": "BRK.B",
                "o": 450,
                "h": 455,
                "l": 448,
                "c": 454.25,
                "v": 890000,
                "t": "2025-01-21T05:00:00Z"
            },
            { "T": "b", "S": "BAD", "o": "nope", "h": 1, "l": 1, "c": 1, "v": 1, "t": "2025-01-21T15:02:00Z" },
            { "T": "b", "S": "BADTIME", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1, "t": "not-a-date" },
            { "T": "t", "S": "AAPL", "p": 191.0 }
        ])
        .to_string();

        let parsed = parse_alpaca_ws_messages(&raw);
        assert!(parsed.controls.is_empty());
        assert_eq!(parsed.bars.len(), 3);
        assert_eq!(
            parsed.bars[0],
            AlpacaWsBar {
                kind: AlpacaWsBarKind::Bar,
                symbol: "AAPL".to_string(),
                open_time: 1_737_471_660,
                open: 190.1,
                high: 191.2,
                low: 189.9,
                close: 190.8,
                volume: 12000.0,
            }
        );
        assert_eq!(
            parsed.bars[1],
            AlpacaWsBar {
                kind: AlpacaWsBarKind::UpdatedBar,
                symbol: "AAPL".to_string(),
                open_time: 1_737_471_660,
                open: 190.1,
                high: 191.5,
                low: 189.9,
                close: 191.0,
                volume: 13500.0,
            }
        );
        assert_eq!(
            parsed.bars[2],
            AlpacaWsBar {
                kind: AlpacaWsBarKind::DailyBar,
                symbol: "BRK.B".to_string(),
                open_time: 1_737_435_600,
                open: 450.0,
                high: 455.0,
                low: 448.0,
                close: 454.25,
                volume: 890000.0,
            }
        );
    }

    #[test]
    fn returns_empty_results_for_non_json_or_non_array_payloads() {
        assert_eq!(
            parse_alpaca_ws_messages("not json"),
            ParsedAlpacaWsMessages::default()
        );
        assert_eq!(
            parse_alpaca_ws_messages(r#"{"T":"success"}"#),
            ParsedAlpacaWsMessages::default()
        );
    }
}
