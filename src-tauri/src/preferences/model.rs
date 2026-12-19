use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{DEFAULT_INSTRUMENT, Timeframe};

pub const DEFAULT_RSI_PANE_HEIGHT: f64 = 0.25;
pub const MIN_RSI_PANE_HEIGHT: f64 = 0.15;
pub const MAX_RSI_PANE_HEIGHT: f64 = 0.5;
pub const MAX_FIBONACCI_LEVELS: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundMode {
    Solid,
    Gradient,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundAppearance {
    pub mode: BackgroundMode,
    pub solid_color: String,
    pub gradient_top_color: String,
    pub gradient_bottom_color: String,
}

impl Default for BackgroundAppearance {
    fn default() -> Self {
        Self {
            mode: BackgroundMode::Solid,
            solid_color: "#131722".to_string(),
            gradient_top_color: "#131722".to_string(),
            gradient_bottom_color: "#1e222d".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GridVisibilityMode {
    Both,
    Vertical,
    Horizontal,
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridAxisAppearance {
    pub color: String,
    pub opacity: f64,
}

impl Default for GridAxisAppearance {
    fn default() -> Self {
        Self {
            color: "#2a2e39".to_string(),
            opacity: 55.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridAppearance {
    pub mode: GridVisibilityMode,
    pub vertical: GridAxisAppearance,
    pub horizontal: GridAxisAppearance,
}

impl Default for GridAppearance {
    fn default() -> Self {
        Self {
            mode: GridVisibilityMode::Both,
            vertical: GridAxisAppearance::default(),
            horizontal: GridAxisAppearance::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandlePartAppearance {
    pub enabled: bool,
    pub bullish: String,
    pub bearish: String,
}

impl Default for CandlePartAppearance {
    fn default() -> Self {
        Self {
            enabled: true,
            bullish: "#26a69a".to_string(),
            bearish: "#ef5350".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CandlesAppearance {
    pub body: CandlePartAppearance,
    pub border: CandlePartAppearance,
    pub wick: CandlePartAppearance,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChartAppearance {
    pub background: BackgroundAppearance,
    pub grid: GridAppearance,
    pub candles: CandlesAppearance,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorElementAppearance {
    pub color: String,
    pub transparency: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsiAppearance {
    pub line: IndicatorElementAppearance,
    pub divergence: IndicatorElementAppearance,
    pub failure_swing: IndicatorElementAppearance,
    pub below_threshold: IndicatorElementAppearance,
    pub above_threshold: IndicatorElementAppearance,
    pub shade: IndicatorElementAppearance,
    pub lower_guide: IndicatorElementAppearance,
    pub center_guide: IndicatorElementAppearance,
    pub upper_guide: IndicatorElementAppearance,
}

impl Default for RsiAppearance {
    fn default() -> Self {
        Self {
            line: IndicatorElementAppearance {
                color: "#b39ddb".to_string(),
                transparency: 0.0,
            },
            divergence: IndicatorElementAppearance {
                color: "#2196ff".to_string(),
                transparency: 0.0,
            },
            failure_swing: IndicatorElementAppearance {
                color: "#2196ff".to_string(),
                transparency: 0.0,
            },
            below_threshold: IndicatorElementAppearance {
                color: "#00b0ff".to_string(),
                transparency: 0.0,
            },
            above_threshold: IndicatorElementAppearance {
                color: "#00b0ff".to_string(),
                transparency: 0.0,
            },
            shade: IndicatorElementAppearance {
                color: "#7e57c2".to_string(),
                transparency: 90.0,
            },
            lower_guide: IndicatorElementAppearance {
                color: "#2a2e39".to_string(),
                transparency: 45.0,
            },
            center_guide: IndicatorElementAppearance {
                color: "#2a2e39".to_string(),
                transparency: 45.0,
            },
            upper_guide: IndicatorElementAppearance {
                color: "#2a2e39".to_string(),
                transparency: 45.0,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsiThresholds {
    pub lower: f64,
    pub upper: f64,
}

impl Default for RsiThresholds {
    fn default() -> Self {
        Self {
            lower: 30.0,
            upper: 70.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RsiPreferences {
    pub enabled: bool,
    pub length: u32,
    pub swing_strength: u32,
    pub max_pattern_span: u32,
    pub divergence_enabled: bool,
    pub failure_swings_enabled: bool,
    pub thresholds: RsiThresholds,
    pub appearance: RsiAppearance,
}

impl Default for RsiPreferences {
    fn default() -> Self {
        Self {
            enabled: false,
            length: 14,
            swing_strength: 1,
            max_pattern_span: 60,
            divergence_enabled: true,
            failure_swings_enabled: true,
            thresholds: RsiThresholds::default(),
            appearance: RsiAppearance::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BollingerPreferences {
    pub enabled: bool,
    pub length: u32,
    pub multiplier: f64,
}

impl Default for BollingerPreferences {
    fn default() -> Self {
        Self {
            enabled: false,
            length: 20,
            multiplier: 2.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorPreferences {
    pub rsi: RsiPreferences,
    pub bollinger: BollingerPreferences,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PriceScaleMode {
    Linear,
    Log,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceScalePreferences {
    pub auto_fit: bool,
    pub mode: PriceScaleMode,
}

impl Default for PriceScalePreferences {
    fn default() -> Self {
        Self {
            auto_fit: true,
            mode: PriceScaleMode::Linear,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimezoneMode {
    Local,
    Utc,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectangleStyle {
    pub border_color: String,
    pub border_opacity: f64,
    pub border_width: f64,
    pub fill_color: String,
    pub fill_opacity: f64,
}

impl Default for RectangleStyle {
    fn default() -> Self {
        Self {
            border_color: "#2962ff".to_string(),
            border_opacity: 1.0,
            border_width: 1.0,
            fill_color: "#2962ff".to_string(),
            fill_opacity: 0.2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FibonacciLevel {
    pub ratio: f64,
    pub enabled: bool,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FibonacciLabelFormat {
    Values,
    Percent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FibonacciLabelAlign {
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FibonacciRetracementStyle {
    pub levels: Vec<FibonacciLevel>,
    pub use_single_color: bool,
    pub single_color: String,
    pub line_width: u32,
    pub background_opacity: f64,
    pub show_trendline: bool,
    pub show_labels: bool,
    pub show_prices: bool,
    pub label_format: FibonacciLabelFormat,
    pub label_align: FibonacciLabelAlign,
    pub extend_left: bool,
    pub extend_right: bool,
    pub reverse: bool,
}

impl Default for FibonacciRetracementStyle {
    fn default() -> Self {
        Self {
            levels: vec![
                FibonacciLevel {
                    ratio: 0.0,
                    enabled: true,
                    color: "#787b86".to_string(),
                },
                FibonacciLevel {
                    ratio: 0.236,
                    enabled: true,
                    color: "#f23645".to_string(),
                },
                FibonacciLevel {
                    ratio: 0.382,
                    enabled: true,
                    color: "#ff9800".to_string(),
                },
                FibonacciLevel {
                    ratio: 0.5,
                    enabled: true,
                    color: "#ffeb3b".to_string(),
                },
                FibonacciLevel {
                    ratio: 0.618,
                    enabled: true,
                    color: "#4caf50".to_string(),
                },
                FibonacciLevel {
                    ratio: 0.786,
                    enabled: true,
                    color: "#00bcd4".to_string(),
                },
                FibonacciLevel {
                    ratio: 1.0,
                    enabled: true,
                    color: "#2962ff".to_string(),
                },
                FibonacciLevel {
                    ratio: 1.618,
                    enabled: false,
                    color: "#673ab7".to_string(),
                },
                FibonacciLevel {
                    ratio: 2.618,
                    enabled: false,
                    color: "#9c27b0".to_string(),
                },
                FibonacciLevel {
                    ratio: 3.618,
                    enabled: false,
                    color: "#e91e63".to_string(),
                },
                FibonacciLevel {
                    ratio: 4.236,
                    enabled: false,
                    color: "#8bc34a".to_string(),
                },
            ],
            use_single_color: false,
            single_color: "#2962ff".to_string(),
            line_width: 1,
            background_opacity: 0.12,
            show_trendline: true,
            show_labels: true,
            show_prices: true,
            label_format: FibonacciLabelFormat::Values,
            label_align: FibonacciLabelAlign::Left,
            extend_left: false,
            extend_right: false,
            reverse: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RayLineStyle {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RayStyle {
    pub color: String,
    pub opacity: f64,
    pub line_width: u32,
    pub line_style: RayLineStyle,
}

impl Default for RayStyle {
    fn default() -> Self {
        Self {
            color: "#2962ff".to_string(),
            opacity: 1.0,
            line_width: 1,
            line_style: RayLineStyle::Solid,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DrawingDefaults {
    pub rectangle: RectangleStyle,
    pub fibonacci_retracement: FibonacciRetracementStyle,
    pub ray: RayStyle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MagnetStrength {
    #[default]
    Weak,
    Strong,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MagnetMode {
    pub enabled: bool,
    pub strength: MagnetStrength,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPreferences {
    #[serde(default)]
    pub magnet_mode: MagnetMode,
    pub instrument: String,
    pub timeframe: Timeframe,
    pub chart_appearance: ChartAppearance,
    pub indicator_preferences: IndicatorPreferences,
    pub rsi_pane_height: f64,
    pub price_scale: PriceScalePreferences,
    pub timezone: TimezoneMode,
    pub drawing_defaults: DrawingDefaults,
}

impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            magnet_mode: MagnetMode::default(),
            instrument: DEFAULT_INSTRUMENT.to_string(),
            timeframe: Timeframe::D1,
            chart_appearance: ChartAppearance::default(),
            indicator_preferences: IndicatorPreferences::default(),
            rsi_pane_height: DEFAULT_RSI_PANE_HEIGHT,
            price_scale: PriceScalePreferences::default(),
            timezone: TimezoneMode::Local,
            drawing_defaults: DrawingDefaults::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadPreferencesResult {
    pub preferences: DesktopPreferences,
    pub warning: Option<String>,
}

pub fn normalize_instrument_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_ascii_uppercase();
    let (exchange, raw_symbol) = trimmed.split_once(':')?;
    if raw_symbol.contains(':') {
        return None;
    }

    let symbol = if raw_symbol.contains('/') {
        raw_symbol.to_string()
    } else if raw_symbol.contains('-') {
        raw_symbol.replacen('-', "/", 1)
    } else {
        raw_symbol.to_string()
    };

    if !is_valid_exchange(exchange) || !is_valid_symbol(&symbol) {
        return None;
    }

    Some(format!("{exchange}:{symbol}"))
}

fn is_valid_exchange(exchange: &str) -> bool {
    !exchange.is_empty()
        && exchange
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_valid_symbol(symbol: &str) -> bool {
    if let Some((base, quote)) = symbol.split_once('/') {
        return !base.is_empty()
            && !quote.is_empty()
            && !quote.contains('/')
            && base
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
            && quote
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    }

    let mut parts = symbol.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    if first.is_empty()
        || !first
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return false;
    }
    parts.all(|segment| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    })
}

fn normalize_hex_color(value: Option<&Value>) -> Option<String> {
    let s = value?.as_str()?;
    let bytes = s.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Some(s.to_ascii_lowercase())
    } else {
        None
    }
}

fn finite_in_range(value: Option<&Value>, min: f64, max: f64) -> Option<f64> {
    let n = value?.as_f64()?;
    if n.is_finite() && n >= min && n <= max {
        Some(n)
    } else {
        None
    }
}

fn int_in_range(value: Option<&Value>, min: u64, max: u64) -> Option<u32> {
    let v = value?;
    if let Some(n) = v.as_u64() {
        if n >= min && n <= max {
            return u32::try_from(n).ok();
        }
        return None;
    }
    let f = v.as_f64()?;
    if f.is_finite() && f.fract() == 0.0 && f >= min as f64 && f <= max as f64 {
        Some(f as u32)
    } else {
        None
    }
}

fn valid_bollinger_multiplier(value: Option<&Value>) -> Option<f64> {
    let n = finite_in_range(value, 0.1, 10.0)?;
    if (n * 10.0 - (n * 10.0).round()).abs() < 1e-10 {
        Some(n)
    } else {
        None
    }
}

/// Restores preferences field-by-field from a stored JSON object so missing or invalid individual
/// fields default independently without discarding valid sibling settings.
pub fn normalize_preferences_from_object(obj: &Map<String, Value>) -> DesktopPreferences {
    let defaults = DesktopPreferences::default();

    let instrument = obj
        .get("instrument")
        .and_then(Value::as_str)
        .and_then(normalize_instrument_id)
        .unwrap_or(defaults.instrument);

    let timeframe = obj
        .get("timeframe")
        .and_then(Value::as_str)
        .and_then(Timeframe::parse)
        .unwrap_or(defaults.timeframe);

    let chart_appearance = normalize_chart_appearance(obj.get("chartAppearance"));
    let indicator_preferences = normalize_indicator_preferences(obj.get("indicatorPreferences"));

    let rsi_pane_height = finite_in_range(
        obj.get("rsiPaneHeight"),
        MIN_RSI_PANE_HEIGHT,
        MAX_RSI_PANE_HEIGHT,
    )
    .unwrap_or(defaults.rsi_pane_height);

    let price_scale = normalize_price_scale(obj.get("priceScale"));

    let timezone = match obj.get("timezone").and_then(Value::as_str) {
        Some("utc") => TimezoneMode::Utc,
        Some("local") => TimezoneMode::Local,
        _ => defaults.timezone,
    };

    let drawing_defaults = normalize_drawing_defaults(obj.get("drawingDefaults"));

    let magnet = obj.get("magnetMode").and_then(Value::as_object);
    let magnet_mode = MagnetMode {
        enabled: magnet
            .and_then(|m| m.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        strength: match magnet
            .and_then(|m| m.get("strength"))
            .and_then(Value::as_str)
        {
            Some("strong") => MagnetStrength::Strong,
            _ => MagnetStrength::Weak,
        },
    };

    DesktopPreferences {
        magnet_mode,
        instrument,
        timeframe,
        chart_appearance,
        indicator_preferences,
        rsi_pane_height,
        price_scale,
        timezone,
        drawing_defaults,
    }
}

fn normalize_chart_appearance(value: Option<&Value>) -> ChartAppearance {
    let defaults = ChartAppearance::default();
    let Some(obj) = value.and_then(Value::as_object) else {
        return defaults;
    };

    let background = match obj.get("background").and_then(Value::as_object) {
        Some(bg) => BackgroundAppearance {
            mode: match bg.get("mode").and_then(Value::as_str) {
                Some("solid") => BackgroundMode::Solid,
                Some("gradient") => BackgroundMode::Gradient,
                _ => defaults.background.mode,
            },
            solid_color: normalize_hex_color(bg.get("solidColor"))
                .unwrap_or(defaults.background.solid_color),
            gradient_top_color: normalize_hex_color(bg.get("gradientTopColor"))
                .unwrap_or(defaults.background.gradient_top_color),
            gradient_bottom_color: normalize_hex_color(bg.get("gradientBottomColor"))
                .unwrap_or(defaults.background.gradient_bottom_color),
        },
        None => defaults.background,
    };

    let grid = match obj.get("grid").and_then(Value::as_object) {
        Some(g) => GridAppearance {
            mode: match g.get("mode").and_then(Value::as_str) {
                Some("both") => GridVisibilityMode::Both,
                Some("vertical") => GridVisibilityMode::Vertical,
                Some("horizontal") => GridVisibilityMode::Horizontal,
                Some("none") => GridVisibilityMode::None,
                _ => defaults.grid.mode,
            },
            vertical: normalize_grid_axis(g.get("vertical"), defaults.grid.vertical),
            horizontal: normalize_grid_axis(g.get("horizontal"), defaults.grid.horizontal),
        },
        None => defaults.grid,
    };

    let candles = match obj.get("candles").and_then(Value::as_object) {
        Some(c) => CandlesAppearance {
            body: normalize_candle_part(c.get("body"), defaults.candles.body),
            border: normalize_candle_part(c.get("border"), defaults.candles.border),
            wick: normalize_candle_part(c.get("wick"), defaults.candles.wick),
        },
        None => defaults.candles,
    };

    ChartAppearance {
        background,
        grid,
        candles,
    }
}

fn normalize_grid_axis(value: Option<&Value>, fallback: GridAxisAppearance) -> GridAxisAppearance {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    GridAxisAppearance {
        color: normalize_hex_color(obj.get("color")).unwrap_or(fallback.color),
        opacity: finite_in_range(obj.get("opacity"), 0.0, 100.0).unwrap_or(fallback.opacity),
    }
}

fn normalize_candle_part(
    value: Option<&Value>,
    fallback: CandlePartAppearance,
) -> CandlePartAppearance {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    CandlePartAppearance {
        enabled: obj
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.enabled),
        bullish: normalize_hex_color(obj.get("bullish")).unwrap_or(fallback.bullish),
        bearish: normalize_hex_color(obj.get("bearish")).unwrap_or(fallback.bearish),
    }
}

fn normalize_indicator_preferences(value: Option<&Value>) -> IndicatorPreferences {
    let defaults = IndicatorPreferences::default();
    let Some(obj) = value.and_then(Value::as_object) else {
        return defaults;
    };

    let rsi = match obj.get("rsi").and_then(Value::as_object) {
        Some(r) => {
            let d = defaults.rsi;
            let thresholds = match r.get("thresholds").and_then(Value::as_object) {
                Some(t) => match (
                    finite_in_range(t.get("lower"), 0.0, 100.0),
                    finite_in_range(t.get("upper"), 0.0, 100.0),
                ) {
                    (Some(lower), Some(upper)) if lower < upper => RsiThresholds { lower, upper },
                    _ => d.thresholds,
                },
                None => d.thresholds,
            };
            RsiPreferences {
                enabled: r
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(d.enabled),
                length: int_in_range(r.get("length"), 1, 500).unwrap_or(d.length),
                swing_strength: int_in_range(r.get("swingStrength"), 1, 10)
                    .unwrap_or(d.swing_strength),
                max_pattern_span: int_in_range(r.get("maxPatternSpan"), 1, u32::MAX as u64)
                    .unwrap_or(d.max_pattern_span),
                divergence_enabled: r
                    .get("divergenceEnabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(d.divergence_enabled),
                failure_swings_enabled: r
                    .get("failureSwingsEnabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(d.failure_swings_enabled),
                thresholds,
                appearance: normalize_rsi_appearance(r.get("appearance")),
            }
        }
        None => defaults.rsi,
    };

    let bollinger = match obj.get("bollinger").and_then(Value::as_object) {
        Some(b) => {
            let d = defaults.bollinger;
            BollingerPreferences {
                enabled: b
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(d.enabled),
                length: int_in_range(b.get("length"), 2, 500).unwrap_or(d.length),
                multiplier: valid_bollinger_multiplier(b.get("multiplier")).unwrap_or(d.multiplier),
            }
        }
        None => defaults.bollinger,
    };

    IndicatorPreferences { rsi, bollinger }
}

fn normalize_rsi_element(
    value: Option<&Value>,
    fallback: IndicatorElementAppearance,
) -> IndicatorElementAppearance {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    IndicatorElementAppearance {
        color: normalize_hex_color(obj.get("color")).unwrap_or(fallback.color),
        transparency: finite_in_range(obj.get("transparency"), 0.0, 100.0)
            .unwrap_or(fallback.transparency),
    }
}

fn normalize_rsi_appearance(value: Option<&Value>) -> RsiAppearance {
    let d = RsiAppearance::default();
    let Some(obj) = value.and_then(Value::as_object) else {
        return d;
    };
    RsiAppearance {
        line: normalize_rsi_element(obj.get("line"), d.line),
        divergence: normalize_rsi_element(obj.get("divergence"), d.divergence),
        failure_swing: normalize_rsi_element(obj.get("failureSwing"), d.failure_swing),
        below_threshold: normalize_rsi_element(obj.get("belowThreshold"), d.below_threshold),
        above_threshold: normalize_rsi_element(obj.get("aboveThreshold"), d.above_threshold),
        shade: normalize_rsi_element(obj.get("shade"), d.shade),
        lower_guide: normalize_rsi_element(obj.get("lowerGuide"), d.lower_guide),
        center_guide: normalize_rsi_element(obj.get("centerGuide"), d.center_guide),
        upper_guide: normalize_rsi_element(obj.get("upperGuide"), d.upper_guide),
    }
}

fn normalize_price_scale(value: Option<&Value>) -> PriceScalePreferences {
    let d = PriceScalePreferences::default();
    let Some(obj) = value.and_then(Value::as_object) else {
        return d;
    };
    PriceScalePreferences {
        auto_fit: obj
            .get("autoFit")
            .and_then(Value::as_bool)
            .unwrap_or(d.auto_fit),
        mode: match obj.get("mode").and_then(Value::as_str) {
            Some("linear") => PriceScaleMode::Linear,
            Some("log") => PriceScaleMode::Log,
            _ => d.mode,
        },
    }
}

fn normalize_drawing_defaults(value: Option<&Value>) -> DrawingDefaults {
    let d = DrawingDefaults::default();
    let Some(obj) = value.and_then(Value::as_object) else {
        return d;
    };
    DrawingDefaults {
        rectangle: normalize_rectangle_style(obj.get("rectangle"), d.rectangle),
        fibonacci_retracement: normalize_fibonacci_style(
            obj.get("fibonacciRetracement"),
            d.fibonacci_retracement,
        ),
        ray: normalize_ray_style(obj.get("ray"), d.ray),
    }
}

fn normalize_rectangle_style(value: Option<&Value>, fallback: RectangleStyle) -> RectangleStyle {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    RectangleStyle {
        border_color: normalize_hex_color(obj.get("borderColor")).unwrap_or(fallback.border_color),
        border_opacity: finite_in_range(obj.get("borderOpacity"), 0.0, 1.0)
            .unwrap_or(fallback.border_opacity),
        border_width: finite_in_range(obj.get("borderWidth"), 1.0, 4.0)
            .unwrap_or(fallback.border_width),
        fill_color: normalize_hex_color(obj.get("fillColor")).unwrap_or(fallback.fill_color),
        fill_opacity: finite_in_range(obj.get("fillOpacity"), 0.0, 1.0)
            .unwrap_or(fallback.fill_opacity),
    }
}

fn normalize_fibonacci_levels(value: Option<&Value>) -> Option<Vec<FibonacciLevel>> {
    let arr = value?.as_array()?;
    if arr.len() > MAX_FIBONACCI_LEVELS {
        return None;
    }
    let mut levels = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        let ratio = obj.get("ratio")?.as_f64()?;
        if !ratio.is_finite() {
            return None;
        }
        let enabled = obj.get("enabled")?.as_bool()?;
        let color = normalize_hex_color(obj.get("color"))?;
        levels.push(FibonacciLevel {
            ratio,
            enabled,
            color,
        });
    }
    Some(levels)
}

fn normalize_fibonacci_style(
    value: Option<&Value>,
    fallback: FibonacciRetracementStyle,
) -> FibonacciRetracementStyle {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    FibonacciRetracementStyle {
        levels: normalize_fibonacci_levels(obj.get("levels")).unwrap_or(fallback.levels),
        use_single_color: obj
            .get("useSingleColor")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.use_single_color),
        single_color: normalize_hex_color(obj.get("singleColor")).unwrap_or(fallback.single_color),
        line_width: int_in_range(obj.get("lineWidth"), 1, 4).unwrap_or(fallback.line_width),
        background_opacity: finite_in_range(obj.get("backgroundOpacity"), 0.0, 1.0)
            .unwrap_or(fallback.background_opacity),
        show_trendline: obj
            .get("showTrendline")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_trendline),
        show_labels: obj
            .get("showLabels")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_labels),
        show_prices: obj
            .get("showPrices")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.show_prices),
        label_format: match obj.get("labelFormat").and_then(Value::as_str) {
            Some("values") => FibonacciLabelFormat::Values,
            Some("percent") => FibonacciLabelFormat::Percent,
            _ => fallback.label_format,
        },
        label_align: match obj.get("labelAlign").and_then(Value::as_str) {
            Some("left") => FibonacciLabelAlign::Left,
            Some("right") => FibonacciLabelAlign::Right,
            _ => fallback.label_align,
        },
        extend_left: obj
            .get("extendLeft")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.extend_left),
        extend_right: obj
            .get("extendRight")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.extend_right),
        reverse: obj
            .get("reverse")
            .and_then(Value::as_bool)
            .unwrap_or(fallback.reverse),
    }
}

fn normalize_ray_style(value: Option<&Value>, fallback: RayStyle) -> RayStyle {
    let Some(obj) = value.and_then(Value::as_object) else {
        return fallback;
    };
    RayStyle {
        color: normalize_hex_color(obj.get("color")).unwrap_or(fallback.color),
        opacity: finite_in_range(obj.get("opacity"), 0.0, 1.0).unwrap_or(fallback.opacity),
        line_width: int_in_range(obj.get("lineWidth"), 1, 4).unwrap_or(fallback.line_width),
        line_style: match obj.get("lineStyle").and_then(Value::as_str) {
            Some("solid") => RayLineStyle::Solid,
            Some("dashed") => RayLineStyle::Dashed,
            Some("dotted") => RayLineStyle::Dotted,
            _ => fallback.line_style,
        },
    }
}

fn invalid(message: impl Into<String>) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidInput, message)
}

fn require_hex(raw: &str, field: &str) -> Result<String, IpcError> {
    let bytes = raw.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Ok(raw.to_ascii_lowercase())
    } else {
        Err(invalid(format!("{field} must be a 6-digit hex color.")))
    }
}

fn require_range(value: f64, min: f64, max: f64, field: &str) -> Result<f64, IpcError> {
    if value.is_finite() && value >= min && value <= max {
        Ok(value)
    } else {
        Err(invalid(format!("{field} must be between {min} and {max}.")))
    }
}

/// Strictly validates a complete submitted `DesktopPreferences` snapshot before saving.
pub fn validate_submitted_preferences(
    mut prefs: DesktopPreferences,
) -> Result<DesktopPreferences, IpcError> {
    prefs.instrument = normalize_instrument_id(&prefs.instrument).ok_or_else(|| {
        invalid("instrument must be an exchange-qualified identifier (e.g. KRAKEN:BTC/USD).")
    })?;

    // Chart appearance
    prefs.chart_appearance.background.solid_color = require_hex(
        &prefs.chart_appearance.background.solid_color,
        "chartAppearance.background.solidColor",
    )?;
    prefs.chart_appearance.background.gradient_top_color = require_hex(
        &prefs.chart_appearance.background.gradient_top_color,
        "chartAppearance.background.gradientTopColor",
    )?;
    prefs.chart_appearance.background.gradient_bottom_color = require_hex(
        &prefs.chart_appearance.background.gradient_bottom_color,
        "chartAppearance.background.gradientBottomColor",
    )?;

    prefs.chart_appearance.grid.vertical.color = require_hex(
        &prefs.chart_appearance.grid.vertical.color,
        "chartAppearance.grid.vertical.color",
    )?;
    require_range(
        prefs.chart_appearance.grid.vertical.opacity,
        0.0,
        100.0,
        "chartAppearance.grid.vertical.opacity",
    )?;
    prefs.chart_appearance.grid.horizontal.color = require_hex(
        &prefs.chart_appearance.grid.horizontal.color,
        "chartAppearance.grid.horizontal.color",
    )?;
    require_range(
        prefs.chart_appearance.grid.horizontal.opacity,
        0.0,
        100.0,
        "chartAppearance.grid.horizontal.opacity",
    )?;

    for (part, name) in [
        (&mut prefs.chart_appearance.candles.body, "body"),
        (&mut prefs.chart_appearance.candles.border, "border"),
        (&mut prefs.chart_appearance.candles.wick, "wick"),
    ] {
        part.bullish = require_hex(
            &part.bullish,
            &format!("chartAppearance.candles.{name}.bullish"),
        )?;
        part.bearish = require_hex(
            &part.bearish,
            &format!("chartAppearance.candles.{name}.bearish"),
        )?;
    }

    // Indicator preferences: RSI
    let rsi = &mut prefs.indicator_preferences.rsi;
    if !(1..=500).contains(&rsi.length) {
        return Err(invalid(
            "indicatorPreferences.rsi.length must be between 1 and 500.",
        ));
    }
    if !(1..=10).contains(&rsi.swing_strength) {
        return Err(invalid(
            "indicatorPreferences.rsi.swingStrength must be between 1 and 10.",
        ));
    }
    if rsi.max_pattern_span == 0 {
        return Err(invalid(
            "indicatorPreferences.rsi.maxPatternSpan must be a positive integer.",
        ));
    }
    require_range(
        rsi.thresholds.lower,
        0.0,
        100.0,
        "indicatorPreferences.rsi.thresholds.lower",
    )?;
    require_range(
        rsi.thresholds.upper,
        0.0,
        100.0,
        "indicatorPreferences.rsi.thresholds.upper",
    )?;
    if rsi.thresholds.lower >= rsi.thresholds.upper {
        return Err(invalid(
            "indicatorPreferences.rsi.thresholds.lower must be less than upper.",
        ));
    }
    for (el, name) in [
        (&mut rsi.appearance.line, "line"),
        (&mut rsi.appearance.divergence, "divergence"),
        (&mut rsi.appearance.failure_swing, "failureSwing"),
        (&mut rsi.appearance.below_threshold, "belowThreshold"),
        (&mut rsi.appearance.above_threshold, "aboveThreshold"),
        (&mut rsi.appearance.shade, "shade"),
        (&mut rsi.appearance.lower_guide, "lowerGuide"),
        (&mut rsi.appearance.center_guide, "centerGuide"),
        (&mut rsi.appearance.upper_guide, "upperGuide"),
    ] {
        el.color = require_hex(
            &el.color,
            &format!("indicatorPreferences.rsi.appearance.{name}.color"),
        )?;
        require_range(
            el.transparency,
            0.0,
            100.0,
            &format!("indicatorPreferences.rsi.appearance.{name}.transparency"),
        )?;
    }

    // Indicator preferences: Bollinger
    let bb = &prefs.indicator_preferences.bollinger;
    if !(2..=500).contains(&bb.length) {
        return Err(invalid(
            "indicatorPreferences.bollinger.length must be between 2 and 500.",
        ));
    }
    require_range(
        bb.multiplier,
        0.1,
        10.0,
        "indicatorPreferences.bollinger.multiplier",
    )?;
    if (bb.multiplier * 10.0 - (bb.multiplier * 10.0).round()).abs() >= 1e-10 {
        return Err(invalid(
            "indicatorPreferences.bollinger.multiplier must use 0.1 increments.",
        ));
    }

    // RSI pane height
    require_range(
        prefs.rsi_pane_height,
        MIN_RSI_PANE_HEIGHT,
        MAX_RSI_PANE_HEIGHT,
        "rsiPaneHeight",
    )?;

    // Drawing defaults: Rectangle
    let rect = &mut prefs.drawing_defaults.rectangle;
    rect.border_color = require_hex(&rect.border_color, "drawingDefaults.rectangle.borderColor")?;
    require_range(
        rect.border_opacity,
        0.0,
        1.0,
        "drawingDefaults.rectangle.borderOpacity",
    )?;
    require_range(
        rect.border_width,
        1.0,
        4.0,
        "drawingDefaults.rectangle.borderWidth",
    )?;
    rect.fill_color = require_hex(&rect.fill_color, "drawingDefaults.rectangle.fillColor")?;
    require_range(
        rect.fill_opacity,
        0.0,
        1.0,
        "drawingDefaults.rectangle.fillOpacity",
    )?;

    // Drawing defaults: Fibonacci Retracement
    let fib = &mut prefs.drawing_defaults.fibonacci_retracement;
    if fib.levels.len() > MAX_FIBONACCI_LEVELS {
        return Err(invalid(
            "drawingDefaults.fibonacciRetracement.levels must have at most 24 entries.",
        ));
    }
    for level in &mut fib.levels {
        if !level.ratio.is_finite() {
            return Err(invalid(
                "drawingDefaults.fibonacciRetracement.levels ratio must be finite.",
            ));
        }
        level.color = require_hex(
            &level.color,
            "drawingDefaults.fibonacciRetracement.levels.color",
        )?;
    }
    fib.single_color = require_hex(
        &fib.single_color,
        "drawingDefaults.fibonacciRetracement.singleColor",
    )?;
    if !(1..=4).contains(&fib.line_width) {
        return Err(invalid(
            "drawingDefaults.fibonacciRetracement.lineWidth must be between 1 and 4.",
        ));
    }
    require_range(
        fib.background_opacity,
        0.0,
        1.0,
        "drawingDefaults.fibonacciRetracement.backgroundOpacity",
    )?;

    // Drawing defaults: Ray
    let ray = &mut prefs.drawing_defaults.ray;
    ray.color = require_hex(&ray.color, "drawingDefaults.ray.color")?;
    require_range(ray.opacity, 0.0, 1.0, "drawingDefaults.ray.opacity")?;
    if !(1..=4).contains(&ray.line_width) {
        return Err(invalid(
            "drawingDefaults.ray.lineWidth must be between 1 and 4.",
        ));
    }

    Ok(prefs)
}
