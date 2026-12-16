use serde_json::{Value, json};

use crate::market::days_from_civil;

pub const DEFAULT_KRAKEN_WS_URL: &str = "wss://ws.kraken.com/v2";

#[derive(Debug, Clone, PartialEq)]
pub struct KrakenWsOhlcUpdate {
    pub pair: String,
    pub interval_minutes: u32,
    /// UTC bucket open time in Unix seconds.
    pub open_time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum KrakenWsSubscribeRejection {
    /// Rejection carried a numeric `req_id` (which may or may not match a pending request).
    ByRequestId(Option<u64>),
    /// Rejection omitted `req_id` but carried an `ohlc` channel `result`.
    ByChannel { pair: String, interval_minutes: u32 },
    /// Rejection carried neither a usable `req_id` nor an `ohlc` result.
    Unmatched,
}

#[derive(Debug, Clone, PartialEq)]
pub enum KrakenWsServerMessage {
    Ohlc(Vec<KrakenWsOhlcUpdate>),
    SubscribeRejected(KrakenWsSubscribeRejection),
    Ignored,
}

pub fn build_subscribe_message(req_id: u64, pair: &str, interval_minutes: u32) -> String {
    json!({
        "method": "subscribe",
        "req_id": req_id,
        "params": {
            "channel": "ohlc",
            "symbol": [pair],
            "interval": interval_minutes,
            "snapshot": true
        }
    })
    .to_string()
}

pub fn build_unsubscribe_message(pair: &str, interval_minutes: u32) -> String {
    json!({
        "method": "unsubscribe",
        "params": {
            "channel": "ohlc",
            "symbol": [pair],
            "interval": interval_minutes
        }
    })
    .to_string()
}

pub fn parse_kraken_ws_message(raw: &str) -> KrakenWsServerMessage {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return KrakenWsServerMessage::Ignored;
    };

    if map.get("method").and_then(Value::as_str) == Some("subscribe")
        && map.get("success").and_then(Value::as_bool) == Some(false)
    {
        if let Some(req_id_val) = map.get("req_id")
            && req_id_val.is_number()
        {
            return KrakenWsServerMessage::SubscribeRejected(
                KrakenWsSubscribeRejection::ByRequestId(req_id_val.as_u64()),
            );
        }

        if let Some(Value::Object(result)) = map.get("result")
            && result.get("channel").and_then(Value::as_str) == Some("ohlc")
            && let Some(pair) = result.get("symbol").and_then(Value::as_str)
            && let Some(interval) = result
                .get("interval")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
        {
            return KrakenWsServerMessage::SubscribeRejected(
                KrakenWsSubscribeRejection::ByChannel {
                    pair: pair.to_string(),
                    interval_minutes: interval,
                },
            );
        }

        return KrakenWsServerMessage::SubscribeRejected(KrakenWsSubscribeRejection::Unmatched);
    }

    if map.get("channel").and_then(Value::as_str) != Some("ohlc") {
        return KrakenWsServerMessage::Ignored;
    }

    let msg_type = map.get("type").and_then(Value::as_str);
    if msg_type != Some("snapshot") && msg_type != Some("update") {
        return KrakenWsServerMessage::Ignored;
    }

    let Some(Value::Array(items)) = map.get("data") else {
        return KrakenWsServerMessage::Ignored;
    };

    let mut updates = Vec::with_capacity(items.len());
    for item in items {
        let Some(entry) = item.as_object() else {
            continue;
        };
        let Some(pair) = entry.get("symbol").and_then(Value::as_str) else {
            continue;
        };
        let Some(interval_begin) = entry.get("interval_begin").and_then(Value::as_str) else {
            continue;
        };
        let Some(interval_minutes) = entry
            .get("interval")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
        else {
            continue;
        };
        let Some(open) = finite_f64(entry.get("open")) else {
            continue;
        };
        let Some(high) = finite_f64(entry.get("high")) else {
            continue;
        };
        let Some(low) = finite_f64(entry.get("low")) else {
            continue;
        };
        let Some(close) = finite_f64(entry.get("close")) else {
            continue;
        };
        let Some(volume) = finite_f64(entry.get("volume")) else {
            continue;
        };
        if volume < 0.0 {
            continue;
        }
        let Some(open_time) = parse_rfc3339_unix_seconds(interval_begin) else {
            continue;
        };

        updates.push(KrakenWsOhlcUpdate {
            pair: pair.to_string(),
            interval_minutes,
            open_time,
            open,
            high,
            low,
            close,
            volume,
        });
    }

    if updates.is_empty() {
        KrakenWsServerMessage::Ignored
    } else {
        KrakenWsServerMessage::Ohlc(updates)
    }
}

fn finite_f64(value: Option<&Value>) -> Option<f64> {
    let n = value?.as_f64()?;
    if n.is_finite() { Some(n) } else { None }
}

/// Parses an RFC 3339 timestamp (e.g. `2024-01-01T01:00:00.000000000Z` or with `+HH:MM` offset)
/// into floored Unix seconds.
pub fn parse_rfc3339_unix_seconds(raw: &str) -> Option<i64> {
    let bytes = raw.as_bytes();
    // Minimum length: "YYYY-MM-DDTHH:MM:SSZ" (20 bytes)
    if bytes.len() < 20 {
        return None;
    }
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || (bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }

    let year: i64 = raw.get(0..4)?.parse().ok()?;
    let month: u32 = raw.get(5..7)?.parse().ok()?;
    let day: u32 = raw.get(8..10)?.parse().ok()?;
    let hour: u32 = raw.get(11..13)?.parse().ok()?;
    let minute: u32 = raw.get(14..16)?.parse().ok()?;
    let second: u32 = raw.get(17..19)?.parse().ok()?;

    if !(1..=12).contains(&month)
        || !(1..=days_in_month(year, month)).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }

    let mut rest = raw.get(19..)?;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let frac_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
        if frac_len == 0 {
            return None;
        }
        rest = &after_dot[frac_len..];
    }

    let offset_seconds: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) {
        let sign = if rest.starts_with('+') { 1 } else { -1 };
        if rest.as_bytes()[3] != b':' {
            return None;
        }
        let off_h: i64 = rest.get(1..3)?.parse().ok()?;
        let off_m: i64 = rest.get(4..6)?.parse().ok()?;
        if off_h > 23 || off_m > 59 {
            return None;
        }
        sign * (off_h * 3600 + off_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    let secs = days
        .checked_mul(86_400)?
        .checked_add((hour as i64) * 3600 + (minute as i64) * 60 + (second as i64))?
        .checked_sub(offset_seconds)?;

    Some(secs)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ohlc_snapshot_and_update_frames_and_ignores_unrelated_messages() {
        assert_eq!(
            parse_kraken_ws_message(r#"{"channel":"heartbeat"}"#),
            KrakenWsServerMessage::Ignored
        );
        assert_eq!(
            parse_kraken_ws_message(r#"{"channel":"status","type":"update","data":[]}"#),
            KrakenWsServerMessage::Ignored
        );
        assert_eq!(
            parse_kraken_ws_message(r#"{"method":"subscribe","success":true}"#),
            KrakenWsServerMessage::Ignored
        );
        assert_eq!(
            parse_kraken_ws_message("not-json"),
            KrakenWsServerMessage::Ignored
        );
        assert_eq!(
            parse_kraken_ws_message("null"),
            KrakenWsServerMessage::Ignored
        );
        assert_eq!(
            parse_kraken_ws_message("[]"),
            KrakenWsServerMessage::Ignored
        );

        let frame = json!({
            "channel": "ohlc",
            "type": "update",
            "data": [
                {
                    "symbol": "BTC/USD",
                    "interval": 60,
                    "interval_begin": "2024-01-01T01:00:00.000000000Z",
                    "open": 42300.5,
                    "high": 42500.0,
                    "low": 42150.2,
                    "close": 42480.1,
                    "volume": 15.75
                }
            ]
        })
        .to_string();

        assert_eq!(
            parse_kraken_ws_message(&frame),
            KrakenWsServerMessage::Ohlc(vec![KrakenWsOhlcUpdate {
                pair: "BTC/USD".to_string(),
                interval_minutes: 60,
                open_time: 1_704_070_800,
                open: 42300.5,
                high: 42500.0,
                low: 42150.2,
                close: 42480.1,
                volume: 15.75,
            }])
        );

        let snapshot = json!({
            "channel": "ohlc",
            "type": "snapshot",
            "data": [
                null,
                { "symbol": "BTC/USD" },
                {
                    "symbol": "ETH/USD",
                    "interval": 1440,
                    "interval_begin": "2024-02-29T00:00:00Z",
                    "open": 3000.0,
                    "high": 3200.0,
                    "low": 2950.0,
                    "close": 3100.0,
                    "volume": 42.0
                }
            ]
        })
        .to_string();

        assert_eq!(
            parse_kraken_ws_message(&snapshot),
            KrakenWsServerMessage::Ohlc(vec![KrakenWsOhlcUpdate {
                pair: "ETH/USD".to_string(),
                interval_minutes: 1440,
                open_time: 1_709_164_800,
                open: 3000.0,
                high: 3200.0,
                low: 2950.0,
                close: 3100.0,
                volume: 42.0,
            }])
        );
    }

    #[test]
    fn parses_subscribe_rejection_by_request_id_or_channel_result() {
        assert_eq!(
            parse_kraken_ws_message(
                r#"{"method":"subscribe","success":false,"req_id":7,"error":"Currency pair not supported"}"#
            ),
            KrakenWsServerMessage::SubscribeRejected(KrakenWsSubscribeRejection::ByRequestId(
                Some(7)
            ))
        );

        // Negative numeric req_id still classifies as ByRequestId(None) so it does not fall back to result.
        assert_eq!(
            parse_kraken_ws_message(
                r#"{"method":"subscribe","success":false,"req_id":-1,"result":{"channel":"ohlc","symbol":"BTC/USD","interval":60}}"#
            ),
            KrakenWsServerMessage::SubscribeRejected(KrakenWsSubscribeRejection::ByRequestId(None))
        );

        assert_eq!(
            parse_kraken_ws_message(
                r#"{"method":"subscribe","success":false,"result":{"channel":"ohlc","symbol":"ETH/USD","interval":60}}"#
            ),
            KrakenWsServerMessage::SubscribeRejected(KrakenWsSubscribeRejection::ByChannel {
                pair: "ETH/USD".to_string(),
                interval_minutes: 60,
            })
        );

        assert_eq!(
            parse_kraken_ws_message(r#"{"method":"subscribe","success":false}"#),
            KrakenWsServerMessage::SubscribeRejected(KrakenWsSubscribeRejection::Unmatched)
        );

        assert_eq!(
            parse_kraken_ws_message(r#"{"method":"unsubscribe","success":false,"req_id":7}"#),
            KrakenWsServerMessage::Ignored
        );
    }

    #[test]
    fn builds_exact_kraken_v2_subscribe_and_unsubscribe_messages() {
        let sub: Value = serde_json::from_str(&build_subscribe_message(3, "BTC/USD", 60)).unwrap();
        assert_eq!(
            sub,
            json!({
                "method": "subscribe",
                "req_id": 3,
                "params": {
                    "channel": "ohlc",
                    "symbol": ["BTC/USD"],
                    "interval": 60,
                    "snapshot": true
                }
            })
        );

        let unsub: Value = serde_json::from_str(&build_unsubscribe_message("BTC/USD", 60)).unwrap();
        assert_eq!(
            unsub,
            json!({
                "method": "unsubscribe",
                "params": {
                    "channel": "ohlc",
                    "symbol": ["BTC/USD"],
                    "interval": 60
                }
            })
        );
    }

    #[test]
    fn parses_rfc3339_timestamps_with_offsets_and_rejects_invalid_dates() {
        assert_eq!(
            parse_rfc3339_unix_seconds("2024-01-01T00:00:00Z"),
            Some(1_704_067_200)
        );
        assert_eq!(
            parse_rfc3339_unix_seconds("2024-01-01T02:00:00+02:00"),
            Some(1_704_067_200)
        );
        assert_eq!(
            parse_rfc3339_unix_seconds("2023-12-31T19:00:00-05:00"),
            Some(1_704_067_200)
        );
        assert_eq!(parse_rfc3339_unix_seconds("2023-02-29T00:00:00Z"), None);
        assert_eq!(parse_rfc3339_unix_seconds("not-a-timestamp"), None);
    }
}
