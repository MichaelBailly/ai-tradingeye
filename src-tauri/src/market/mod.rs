use std::collections::{BTreeMap, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const DEFAULT_INSTRUMENT: &str = "KRAKEN:BTC/USD";
pub const DEFAULT_TIMEFRAME: Timeframe = Timeframe::D1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Timeframe {
    #[serde(rename = "1H")]
    H1,
    #[serde(rename = "4H")]
    H4,
    #[serde(rename = "1D")]
    D1,
    #[serde(rename = "1W")]
    W1,
    #[serde(rename = "1M")]
    M1,
}

impl Timeframe {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "1H" => Some(Self::H1),
            "4H" => Some(Self::H4),
            "1D" => Some(Self::D1),
            "1W" => Some(Self::W1),
            "1M" => Some(Self::M1),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::H1 => "1H",
            Self::H4 => "4H",
            Self::D1 => "1D",
            Self::W1 => "1W",
            Self::M1 => "1M",
        }
    }

    pub const fn step_seconds(self) -> i64 {
        match self {
            Self::H1 => 3_600,
            Self::H4 => 14_400,
            Self::D1 => 86_400,
            Self::W1 => 604_800,
            Self::M1 => 86_400 * 31,
        }
    }

    pub const fn kraken_interval_minutes(self) -> u32 {
        match self {
            Self::H1 => 60,
            Self::H4 => 240,
            Self::D1 | Self::W1 | Self::M1 => 1440,
        }
    }

    pub const fn native_kraken(self) -> Self {
        match self {
            Self::W1 | Self::M1 => Self::D1,
            other => other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataProvider {
    Kraken,
    Alpaca,
}

impl DataProvider {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Kraken => "kraken",
            Self::Alpaca => "alpaca",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "kraken" => Some(Self::Kraken),
            "alpaca" => Some(Self::Alpaca),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetClass {
    Crypto,
    UsEquity,
}

impl AssetClass {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Crypto => "crypto",
            Self::UsEquity => "us_equity",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "crypto" => Some(Self::Crypto),
            "us_equity" => Some(Self::UsEquity),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedInstrumentId {
    pub id: String,
    pub exchange: String,
    pub symbol: String,
}

pub fn normalize_instrument_param(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_uppercase();
    let Some(colon_index) = trimmed.find(':') else {
        return trimmed;
    };

    let exchange = &trimmed[..colon_index];
    let raw_symbol = &trimmed[colon_index + 1..];
    let symbol = if raw_symbol.contains('/') {
        raw_symbol.to_string()
    } else if let Some((left, right)) = raw_symbol.split_once('-') {
        format!("{left}/{right}")
    } else {
        raw_symbol.to_string()
    };

    format!("{exchange}:{symbol}")
}

fn is_ascii_alnum_nonempty(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_valid_symbol(symbol: &str) -> bool {
    if let Some((base, quote)) = symbol.split_once('/') {
        !quote.contains('/') && is_ascii_alnum_nonempty(base) && is_ascii_alnum_nonempty(quote)
    } else {
        !symbol.is_empty() && symbol.split('.').all(is_ascii_alnum_nonempty)
    }
}

pub fn parse_instrument_id(raw: &str) -> Option<ParsedInstrumentId> {
    let normalized = normalize_instrument_param(raw);
    let (exchange, symbol) = normalized.split_once(':')?;
    if symbol.contains(':') {
        return None;
    }

    if !is_ascii_alnum_nonempty(exchange) || !is_valid_symbol(symbol) {
        return None;
    }

    Some(ParsedInstrumentId {
        id: format!("{exchange}:{symbol}"),
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Instrument {
    pub id: String,
    pub provider: DataProvider,
    pub asset_class: AssetClass,
    pub exchange: String,
    pub symbol: String,
    pub display_name: String,
    pub base: Option<String>,
    pub quote: Option<String>,
    pub wire_symbol: String,
    pub price_decimals: i64,
    pub volume_decimals: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candle {
    pub open_time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub is_closed: bool,
}

impl Candle {
    pub fn has_finite_numbers(&self) -> bool {
        self.open.is_finite()
            && self.high.is_finite()
            && self.low.is_finite()
            && self.close.is_finite()
            && self.volume.is_finite()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandlesResponse {
    pub instrument: String,
    pub timeframe: Timeframe,
    pub candles: Vec<Candle>,
    pub stale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAvailability {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstrumentsResponse {
    pub instruments: Vec<Instrument>,
    pub stale: bool,
    pub synced_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub providers: Option<BTreeMap<String, ProviderAvailability>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Converts days since 1970-01-01 to (year, month [1..=12], day [1..=31]) in the proleptic Gregorian calendar.
/// Howard Hinnant's civil-from-days algorithm.
pub(crate) fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

/// Converts (year, month [1..=12], day [1..=31]) to days since 1970-01-01.
/// Howard Hinnant's days-from-civil algorithm.
pub(crate) fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Returns the UTC calendar-month bucket start (`YYYY-MM-01T00:00:00Z`) in Unix seconds.
pub fn get_utc_month_start_seconds(open_time_seconds: i64) -> i64 {
    let days = open_time_seconds.div_euclid(86_400);
    let (year, month, _day) = civil_from_days(days);
    days_from_civil(year, month, 1) * 86_400
}

/// Monday `00:00:00 UTC` containing the supplied Unix timestamp.
pub fn get_utc_week_start_seconds(timestamp: i64) -> i64 {
    (timestamp + 3 * 86_400).div_euclid(604_800) * 604_800 - 3 * 86_400
}

/// Aggregate daily Candles into Monday UTC weeks. Omit the leading week if
/// history starts after its Monday opening; never label a partial week's open as Monday's.
pub fn rollup_daily_candles_to_weekly(daily: &[Candle], now_seconds: i64) -> Vec<Candle> {
    rollup_daily_candles_to_weekly_with_coverage(daily, now_seconds, None)
}
pub(crate) fn rollup_daily_candles_to_weekly_with_coverage(
    daily: &[Candle],
    now_seconds: i64,
    coverage_start: Option<i64>,
) -> Vec<Candle> {
    let mut sorted: Vec<&Candle> = daily.iter().collect();
    sorted.sort_by_key(|c| c.open_time);
    let mut weeks = BTreeMap::<i64, Candle>::new();
    let first_open = sorted.first().map(|c| c.open_time).unwrap_or(0);
    for candle in sorted {
        let week = get_utc_week_start_seconds(candle.open_time);
        if week < first_open && !coverage_start.is_some_and(|start| start <= week) {
            continue;
        }
        weeks
            .entry(week)
            .and_modify(|existing| {
                existing.high = existing.high.max(candle.high);
                existing.low = existing.low.min(candle.low);
                existing.close = candle.close;
                existing.volume += candle.volume;
                existing.is_closed &= candle.is_closed;
            })
            .or_insert_with(|| Candle {
                open_time: week,
                is_closed: candle.is_closed && week + 604_800 <= now_seconds,
                ..candle.clone()
            });
    }
    weeks.into_values().collect()
}

/// Synthesizes `1M` Candles by grouping `1D` Candles into UTC calendar-month buckets
/// (`YYYY-MM-01T00:00:00Z`): first open, max high, min low, last close, sum volume.
pub fn rollup_daily_candles_to_monthly(daily_candles: &[Candle]) -> Vec<Candle> {
    if daily_candles.is_empty() {
        return Vec::new();
    }

    let mut sorted: Vec<&Candle> = daily_candles.iter().collect();
    sorted.sort_by_key(|c| c.open_time);

    let mut buckets: HashMap<i64, Candle> = HashMap::new();
    for candle in sorted {
        let month_open_time = get_utc_month_start_seconds(candle.open_time);
        buckets
            .entry(month_open_time)
            .and_modify(|existing| {
                existing.high = existing.high.max(candle.high);
                existing.low = existing.low.min(candle.low);
                existing.close = candle.close;
                existing.volume += candle.volume;
                existing.is_closed = existing.is_closed && candle.is_closed;
            })
            .or_insert_with(|| Candle {
                open_time: month_open_time,
                open: candle.open,
                high: candle.high,
                low: candle.low,
                close: candle.close,
                volume: candle.volume,
                is_closed: candle.is_closed,
            });
    }

    let mut result: Vec<Candle> = buckets.into_values().collect();
    result.sort_by_key(|c| c.open_time);
    result
}

const POPULAR_BASES: &[&str] = &[
    "BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "DOT", "LINK", "LTC", "UNI", "ATOM", "XLM",
    "BCH", "SUI", "NEAR", "APT", "ARB", "OP", "PEPE", "SHIB", "USDT", "USDC",
];

const POPULAR_US_STOCKS: &[&str] = &[
    "SPY", "QQQ", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "GOOG", "META", "TSLA", "BRK.B", "AVGO",
    "JPM", "V", "LLY", "IWM", "DIA", "AMD", "NFLX", "COST", "DIS", "INTC", "GLD", "TLT",
];

fn get_popularity_score(instrument: &Instrument) -> usize {
    if instrument.asset_class == AssetClass::UsEquity {
        let upper = instrument.symbol.to_ascii_uppercase();
        if let Some(rank) = POPULAR_US_STOCKS.iter().position(|&ticker| ticker == upper) {
            return 50 + rank;
        }
        return 550;
    }

    if let (Some(base), Some(quote)) = (instrument.base.as_deref(), instrument.quote.as_deref()) {
        let base_rank = POPULAR_BASES.iter().position(|&b| b == base);
        if let Some(rank) = base_rank {
            if quote == "USD" {
                return rank;
            }
            if quote == "EUR" {
                return 100 + rank;
            }
        }
        return match quote {
            "USD" => 200,
            "EUR" => 300,
            "USDT" | "USDC" => 400,
            _ => 500,
        };
    }

    600
}

pub fn compare_instruments_by_popularity(a: &Instrument, b: &Instrument) -> std::cmp::Ordering {
    get_popularity_score(a)
        .cmp(&get_popularity_score(b))
        .then_with(|| a.symbol.cmp(&b.symbol))
        .then_with(|| a.id.cmp(&b.id))
}

pub fn rank_instruments(instruments: &[Instrument]) -> Vec<Instrument> {
    let mut ranked = instruments.to_vec();
    ranked.sort_by(compare_instruments_by_popularity);
    ranked
}

fn replace_word_xbt(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut result = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 3 <= bytes.len() && &bytes[i..i + 3] == b"XBT" {
            let left_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            let right_ok = i + 3 == bytes.len()
                || !(bytes[i + 3].is_ascii_alphanumeric() || bytes[i + 3] == b'_');
            if left_ok && right_ok {
                result.push_str("BTC");
                i += 3;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }
    result
}

fn normalize_query(raw: &str) -> (String, String, String) {
    let upper = replace_word_xbt(&raw.trim().to_ascii_uppercase());
    let mut normalized = String::with_capacity(upper.len());
    let mut in_sep = false;
    for ch in upper.chars() {
        if ch == '-' || ch.is_whitespace() {
            if !in_sep {
                normalized.push('/');
                in_sep = true;
            }
        } else {
            in_sep = false;
            normalized.push(ch);
        }
    }
    let compact: String = normalized
        .chars()
        .filter(|&c| c != ':' && c != '/')
        .collect();
    (upper, normalized, compact)
}

fn get_search_match_tier(
    instrument: &Instrument,
    upper: &str,
    normalized: &str,
    compact: &str,
) -> Option<u8> {
    let id = instrument.id.to_ascii_uppercase();
    let symbol = instrument.symbol.to_ascii_uppercase();
    let display = instrument.display_name.to_ascii_uppercase();
    let compact_symbol = match (instrument.base.as_deref(), instrument.quote.as_deref()) {
        (Some(base), Some(quote)) => format!("{base}{quote}").to_ascii_uppercase(),
        _ => symbol.replace('.', ""),
    };
    let base = instrument
        .base
        .as_deref()
        .map(str::to_ascii_uppercase)
        .unwrap_or_default();
    let quote = instrument
        .quote
        .as_deref()
        .map(str::to_ascii_uppercase)
        .unwrap_or_default();

    if id == upper || id == normalized || symbol == normalized || compact_symbol == compact {
        return Some(0);
    }
    if (!base.is_empty() && (base == compact || base.starts_with(compact)))
        || symbol == upper
        || symbol.starts_with(upper)
    {
        return Some(1);
    }
    if symbol.starts_with(normalized)
        || compact_symbol.starts_with(compact)
        || display.starts_with(upper)
    {
        return Some(2);
    }
    if !quote.is_empty() && (quote == compact || quote.starts_with(compact)) {
        return Some(3);
    }
    if symbol.contains(normalized)
        || compact_symbol.contains(compact)
        || display.contains(upper)
        || id.contains(upper)
        || id.contains(normalized)
    {
        return Some(4);
    }
    None
}

pub fn filter_and_rank_instruments(instruments: &[Instrument], query: &str) -> Vec<Instrument> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return rank_instruments(instruments);
    }

    let (upper, normalized, compact) = normalize_query(trimmed);
    let mut scored: Vec<(u8, &Instrument)> = instruments
        .iter()
        .filter_map(|instrument| {
            get_search_match_tier(instrument, &upper, &normalized, &compact)
                .map(|tier| (tier, instrument))
        })
        .collect();

    scored.sort_by(|(tier_a, inst_a), (tier_b, inst_b)| {
        tier_a
            .cmp(tier_b)
            .then_with(|| compare_instruments_by_popularity(inst_a, inst_b))
    });

    scored.into_iter().map(|(_, inst)| inst.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weekly_rollup_omits_leading_partial_week_and_waits_until_monday_to_close() {
        let monday = days_from_civil(2025, 12, 29) * 86_400;
        let day = |offset: i64, price: f64| Candle {
            open_time: monday + offset * 86_400,
            open: price,
            high: price + 10.0,
            low: price - 10.0,
            close: price + 5.0,
            volume: 2.0,
            is_closed: true,
        };
        // Unsorted input spanning the year boundary; the current Sunday daily
        // Candle may already be closed in an offline cache, but the week is forming.
        let daily = vec![day(6, 106.0), day(-2, 98.0), day(0, 100.0), day(1, 101.0)];
        let sunday = rollup_daily_candles_to_weekly(&daily, monday + 6 * 86_400 + 3600);
        assert_eq!(
            sunday,
            vec![Candle {
                open_time: monday,
                open: 100.0,
                high: 116.0,
                low: 90.0,
                close: 111.0,
                volume: 6.0,
                is_closed: false
            }]
        );
        let closed = rollup_daily_candles_to_weekly(&daily, monday + 7 * 86_400);
        assert!(closed[0].is_closed);
        assert!(rollup_daily_candles_to_weekly(&[], monday).is_empty());
        assert_eq!(get_utc_week_start_seconds(0), -3 * 86_400);
        assert_eq!(get_utc_week_start_seconds(monday - 1), monday - 604_800);
        assert_eq!(get_utc_week_start_seconds(monday), monday);
    }

    fn crypto(symbol: &str, base: &str, quote: &str) -> Instrument {
        Instrument {
            id: format!("KRAKEN:{symbol}"),
            provider: DataProvider::Kraken,
            asset_class: AssetClass::Crypto,
            exchange: "KRAKEN".to_string(),
            symbol: symbol.to_string(),
            display_name: symbol.to_string(),
            base: Some(base.to_string()),
            quote: Some(quote.to_string()),
            wire_symbol: symbol.to_string(),
            price_decimals: 2,
            volume_decimals: 8,
        }
    }

    #[test]
    fn parses_and_normalizes_canonical_instrument_ids() {
        let parsed = parse_instrument_id("  kraken:btc-usd ").unwrap();
        assert_eq!(parsed.id, "KRAKEN:BTC/USD");
        assert_eq!(parsed.exchange, "KRAKEN");
        assert_eq!(parsed.symbol, "BTC/USD");

        let equity = parse_instrument_id("nyse:brk.b").unwrap();
        assert_eq!(equity.id, "NYSE:BRK.B");
        assert_eq!(equity.symbol, "BRK.B");

        assert!(parse_instrument_id("").is_none());
        assert!(parse_instrument_id("BTC/USD").is_none());
        assert!(parse_instrument_id("KRAKEN:BTC/USD/EUR").is_none());
        assert!(parse_instrument_id("KRAKEN:BTC:USD").is_none());
    }

    #[test]
    fn computes_exact_utc_calendar_month_starts_including_leap_years() {
        // 2024-02-29T12:34:56Z -> 2024-02-01T00:00:00Z (1706745600)
        assert_eq!(get_utc_month_start_seconds(1_709_210_096), 1_706_745_600);
        // 2024-03-01T00:00:00Z -> 2024-03-01T00:00:00Z (1709251200)
        assert_eq!(get_utc_month_start_seconds(1_709_251_200), 1_709_251_200);
        // 2024-01-31T23:59:59Z -> 2024-01-01T00:00:00Z (1704067200)
        assert_eq!(get_utc_month_start_seconds(1_706_745_599), 1_704_067_200);
    }

    #[test]
    fn rolls_up_daily_candles_into_utc_calendar_months() {
        let daily = vec![
            Candle {
                open_time: 1_704_153_600, // 2024-01-02
                open: 105.0,
                high: 120.0,
                low: 100.0,
                close: 115.0,
                volume: 20.0,
                is_closed: true,
            },
            Candle {
                open_time: 1_704_067_200, // 2024-01-01 (out-of-order input)
                open: 100.0,
                high: 110.0,
                low: 95.0,
                close: 105.0,
                volume: 10.0,
                is_closed: true,
            },
            Candle {
                open_time: 1_706_745_600, // 2024-02-01
                open: 116.0,
                high: 130.0,
                low: 112.0,
                close: 128.0,
                volume: 5.0,
                is_closed: false,
            },
        ];

        let monthly = rollup_daily_candles_to_monthly(&daily);
        assert_eq!(monthly.len(), 2);
        assert_eq!(
            monthly[0],
            Candle {
                open_time: 1_704_067_200,
                open: 100.0,
                high: 120.0,
                low: 95.0,
                close: 115.0,
                volume: 30.0,
                is_closed: true,
            }
        );
        assert_eq!(
            monthly[1],
            Candle {
                open_time: 1_706_745_600,
                open: 116.0,
                high: 130.0,
                low: 112.0,
                close: 128.0,
                volume: 5.0,
                is_closed: false,
            }
        );
    }

    #[test]
    fn ranks_and_filters_instruments_with_xbt_alias_and_popularity() {
        let items = vec![
            crypto("ETH/EUR", "ETH", "EUR"),
            crypto("SOL/USD", "SOL", "USD"),
            crypto("BTC/USD", "BTC", "USD"),
            crypto("ETH/USD", "ETH", "USD"),
        ];

        let ranked = rank_instruments(&items);
        let ids: Vec<&str> = ranked.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "KRAKEN:BTC/USD",
                "KRAKEN:ETH/USD",
                "KRAKEN:SOL/USD",
                "KRAKEN:ETH/EUR"
            ]
        );

        let xbt_search = filter_and_rank_instruments(&items, "xbt-usd");
        assert_eq!(xbt_search.len(), 1);
        assert_eq!(xbt_search[0].id, "KRAKEN:BTC/USD");

        let eth_search = filter_and_rank_instruments(&items, "eth");
        let eth_ids: Vec<&str> = eth_search.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(eth_ids, vec!["KRAKEN:ETH/USD", "KRAKEN:ETH/EUR"]);
    }
}
