use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::parse_instrument_id;
pub use crate::preferences::model::{
    FibonacciLabelAlign, FibonacciLabelFormat, FibonacciLevel, FibonacciRetracementStyle,
    MAX_FIBONACCI_LEVELS, RayLineStyle, RayStyle, RectangleStyle,
};

/// Maximum JavaScript safe integer (`Number.MAX_SAFE_INTEGER`).
const MAX_SAFE_INT_F64: f64 = 9_007_199_254_740_991.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DrawingType {
    Rectangle,
    FibonacciRetracement,
    Ray,
}

impl DrawingType {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rectangle => "rectangle",
            Self::FibonacciRetracement => "fibonacci_retracement",
            Self::Ray => "ray",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "rectangle" => Some(Self::Rectangle),
            "fibonacci_retracement" => Some(Self::FibonacciRetracement),
            "ray" => Some(Self::Ray),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingPoint {
    /// UTC Unix timestamp in seconds.
    pub time: i64,
    /// Exact positive finite price level.
    pub price: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Drawing {
    #[serde(rename_all = "camelCase")]
    Rectangle {
        id: String,
        instrument: String,
        points: [DrawingPoint; 2],
        style: RectangleStyle,
        created_at: i64,
        updated_at: i64,
    },
    #[serde(rename_all = "camelCase")]
    FibonacciRetracement {
        id: String,
        instrument: String,
        points: [DrawingPoint; 2],
        style: FibonacciRetracementStyle,
        created_at: i64,
        updated_at: i64,
    },
    #[serde(rename_all = "camelCase")]
    Ray {
        id: String,
        instrument: String,
        points: [DrawingPoint; 2],
        style: RayStyle,
        created_at: i64,
        updated_at: i64,
    },
}

impl Drawing {
    pub fn id(&self) -> &str {
        match self {
            Self::Rectangle { id, .. }
            | Self::FibonacciRetracement { id, .. }
            | Self::Ray { id, .. } => id,
        }
    }

    pub fn instrument(&self) -> &str {
        match self {
            Self::Rectangle { instrument, .. }
            | Self::FibonacciRetracement { instrument, .. }
            | Self::Ray { instrument, .. } => instrument,
        }
    }

    pub const fn drawing_type(&self) -> DrawingType {
        match self {
            Self::Rectangle { .. } => DrawingType::Rectangle,
            Self::FibonacciRetracement { .. } => DrawingType::FibonacciRetracement,
            Self::Ray { .. } => DrawingType::Ray,
        }
    }

    pub fn points(&self) -> &[DrawingPoint; 2] {
        match self {
            Self::Rectangle { points, .. }
            | Self::FibonacciRetracement { points, .. }
            | Self::Ray { points, .. } => points,
        }
    }

    pub fn created_at(&self) -> i64 {
        match self {
            Self::Rectangle { created_at, .. }
            | Self::FibonacciRetracement { created_at, .. }
            | Self::Ray { created_at, .. } => *created_at,
        }
    }

    pub fn updated_at(&self) -> i64 {
        match self {
            Self::Rectangle { updated_at, .. }
            | Self::FibonacciRetracement { updated_at, .. }
            | Self::Ray { updated_at, .. } => *updated_at,
        }
    }

    pub fn serialize_points(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self.points())
    }

    pub fn serialize_style(&self) -> Result<String, serde_json::Error> {
        match self {
            Self::Rectangle { style, .. } => serde_json::to_string(style),
            Self::FibonacciRetracement { style, .. } => serde_json::to_string(style),
            Self::Ray { style, .. } => serde_json::to_string(style),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingsResponse {
    pub instrument: String,
    pub drawings: Vec<Drawing>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ValidatedDrawingPayload {
    Rectangle {
        points: [DrawingPoint; 2],
        style: RectangleStyle,
    },
    FibonacciRetracement {
        points: [DrawingPoint; 2],
        style: FibonacciRetracementStyle,
    },
    Ray {
        points: [DrawingPoint; 2],
        style: RayStyle,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedCreateDrawing {
    pub instrument: String,
    pub payload: ValidatedDrawingPayload,
}

impl ValidatedCreateDrawing {
    pub fn into_drawing(self, id: String, created_at: i64, updated_at: i64) -> Drawing {
        match self.payload {
            ValidatedDrawingPayload::Rectangle { points, style } => Drawing::Rectangle {
                id,
                instrument: self.instrument,
                points,
                style,
                created_at,
                updated_at,
            },
            ValidatedDrawingPayload::FibonacciRetracement { points, style } => {
                Drawing::FibonacciRetracement {
                    id,
                    instrument: self.instrument,
                    points,
                    style,
                    created_at,
                    updated_at,
                }
            }
            ValidatedDrawingPayload::Ray { points, style } => Drawing::Ray {
                id,
                instrument: self.instrument,
                points,
                style,
                created_at,
                updated_at,
            },
        }
    }
}

fn invalid_input(message: impl Into<String>) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidInput, message)
}

pub fn validate_instrument_arg(raw: &str) -> Result<String, IpcError> {
    if raw.trim().is_empty() {
        return Err(invalid_input("instrument must be a non-empty string."));
    }
    parse_instrument_id(raw)
        .map(|parsed| parsed.id)
        .ok_or_else(|| {
            invalid_input(
                "instrument must be an exchange-qualified identifier (e.g. KRAKEN:BTC/USD).",
            )
        })
}

pub fn validate_drawing_id(raw: &str) -> Result<&str, IpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("Missing drawing ID."));
    }
    Ok(trimmed)
}

fn validate_hex_color(value: &Value, error: &str) -> Result<String, IpcError> {
    let s = value.as_str().ok_or_else(|| invalid_input(error))?;
    let bytes = s.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Ok(s.to_ascii_lowercase())
    } else {
        Err(invalid_input(error))
    }
}

fn validate_finite_in_range(
    value: &Value,
    min: f64,
    max: f64,
    error: &str,
) -> Result<f64, IpcError> {
    let n = value.as_f64().ok_or_else(|| invalid_input(error))?;
    if n.is_finite() && n >= min && n <= max {
        Ok(n)
    } else {
        Err(invalid_input(error))
    }
}

fn validate_int_in_range(value: &Value, min: u32, max: u32, error: &str) -> Result<u32, IpcError> {
    if let Some(n) = value.as_u64() {
        if n >= min as u64 && n <= max as u64 {
            return Ok(n as u32);
        }
        return Err(invalid_input(error));
    }
    let f = value.as_f64().ok_or_else(|| invalid_input(error))?;
    if f.is_finite() && f.fract() == 0.0 && f >= min as f64 && f <= max as f64 {
        Ok(f as u32)
    } else {
        Err(invalid_input(error))
    }
}

fn validate_bool(value: &Value, field: &str) -> Result<bool, IpcError> {
    value
        .as_bool()
        .ok_or_else(|| invalid_input(format!("{field} must be a boolean.")))
}

pub fn validate_drawing_point(raw: &Value) -> Result<DrawingPoint, IpcError> {
    let obj = raw.as_object().ok_or_else(|| {
        invalid_input("Each drawing point must be an object with time and price.")
    })?;

    let time = obj
        .get("time")
        .and_then(Value::as_f64)
        .filter(|t| t.is_finite() && *t >= 0.0 && *t <= MAX_SAFE_INT_F64)
        .ok_or_else(|| invalid_input("Point time must be a non-negative finite Unix timestamp."))?;

    let price = obj
        .get("price")
        .and_then(Value::as_f64)
        .filter(|p| p.is_finite() && *p > 0.0)
        .ok_or_else(|| invalid_input("Point price must be a positive finite number."))?;

    Ok(DrawingPoint {
        time: time.round() as i64,
        price,
    })
}

pub fn validate_drawing_points(raw: &Value) -> Result<[DrawingPoint; 2], IpcError> {
    let arr = raw
        .as_array()
        .filter(|a| a.len() == 2)
        .ok_or_else(|| invalid_input("Drawing points must be a 2-element array."))?;

    let p1 = validate_drawing_point(&arr[0])?;
    let p2 = validate_drawing_point(&arr[1])?;
    Ok([p1, p2])
}

pub fn validate_ray_points(raw: &Value) -> Result<[DrawingPoint; 2], IpcError> {
    let points = validate_drawing_points(raw)?;
    if points[0].time == points[1].time && points[0].price == points[1].price {
        return Err(invalid_input(
            "Ray Origin and Direction point must be different.",
        ));
    }
    Ok(points)
}

pub fn validate_rectangle_style(
    raw: Option<&Value>,
    fallback: &RectangleStyle,
) -> Result<RectangleStyle, IpcError> {
    let Some(raw) = raw else {
        return Ok(fallback.clone());
    };
    let obj = raw
        .as_object()
        .ok_or_else(|| invalid_input("Rectangle style must be an object."))?;

    let border_color = match obj.get("borderColor") {
        Some(v) => {
            validate_hex_color(v, "borderColor must be a 6-digit hex color (e.g. #2962ff).")?
        }
        None => fallback.border_color.to_ascii_lowercase(),
    };
    let border_opacity = match obj.get("borderOpacity") {
        Some(v) => validate_finite_in_range(v, 0.0, 1.0, "borderOpacity must be between 0 and 1.")?,
        None => fallback.border_opacity,
    };
    let border_width = match obj.get("borderWidth") {
        Some(v) => validate_finite_in_range(v, 1.0, 4.0, "borderWidth must be between 1 and 4.")?,
        None => fallback.border_width,
    };
    let fill_color = match obj.get("fillColor") {
        Some(v) => validate_hex_color(v, "fillColor must be a 6-digit hex color (e.g. #2962ff).")?,
        None => fallback.fill_color.to_ascii_lowercase(),
    };
    let fill_opacity = match obj.get("fillOpacity") {
        Some(v) => validate_finite_in_range(v, 0.0, 1.0, "fillOpacity must be between 0 and 1.")?,
        None => fallback.fill_opacity,
    };

    Ok(RectangleStyle {
        border_color,
        border_opacity,
        border_width,
        fill_color,
        fill_opacity,
    })
}

pub fn validate_ray_style(raw: Option<&Value>, fallback: &RayStyle) -> Result<RayStyle, IpcError> {
    let Some(raw) = raw else {
        return Ok(fallback.clone());
    };
    let obj = raw
        .as_object()
        .ok_or_else(|| invalid_input("Ray style must be an object."))?;

    let color = match obj.get("color") {
        Some(v) => validate_hex_color(v, "color must be a 6-digit hex color.")?,
        None => fallback.color.to_ascii_lowercase(),
    };
    let opacity = match obj.get("opacity") {
        Some(v) => validate_finite_in_range(v, 0.0, 1.0, "opacity must be between 0 and 1.")?,
        None => fallback.opacity,
    };
    let line_width = match obj.get("lineWidth") {
        Some(v) => validate_int_in_range(v, 1, 4, "lineWidth must be an integer from 1 to 4.")?,
        None => fallback.line_width,
    };
    let line_style = match obj.get("lineStyle") {
        Some(v) => match v.as_str() {
            Some("solid") => RayLineStyle::Solid,
            Some("dashed") => RayLineStyle::Dashed,
            Some("dotted") => RayLineStyle::Dotted,
            _ => return Err(invalid_input("lineStyle must be solid, dashed or dotted.")),
        },
        None => fallback.line_style,
    };

    Ok(RayStyle {
        color,
        opacity,
        line_width,
        line_style,
    })
}

pub fn validate_fibonacci_retracement_style(
    raw: Option<&Value>,
    fallback: &FibonacciRetracementStyle,
) -> Result<FibonacciRetracementStyle, IpcError> {
    let Some(raw) = raw else {
        return Ok(fallback.clone());
    };
    let obj = raw
        .as_object()
        .ok_or_else(|| invalid_input("Fibonacci Retracement style must be an object."))?;

    let levels = match obj.get("levels") {
        Some(v) => {
            let arr = v
                .as_array()
                .filter(|a| a.len() <= MAX_FIBONACCI_LEVELS)
                .ok_or_else(|| invalid_input("levels must be an array of at most 24 entries."))?;
            let mut validated = Vec::with_capacity(arr.len());
            for item in arr {
                let level_obj = item.as_object().ok_or_else(|| {
                    invalid_input(
                        "Each level requires a finite ratio, enabled boolean and hex color.",
                    )
                })?;
                let ratio = level_obj
                    .get("ratio")
                    .and_then(Value::as_f64)
                    .filter(|r| r.is_finite())
                    .ok_or_else(|| {
                        invalid_input(
                            "Each level requires a finite ratio, enabled boolean and hex color.",
                        )
                    })?;
                let enabled = level_obj
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| {
                        invalid_input(
                            "Each level requires a finite ratio, enabled boolean and hex color.",
                        )
                    })?;
                let color = level_obj
                    .get("color")
                    .ok_or_else(|| {
                        invalid_input(
                            "Each level requires a finite ratio, enabled boolean and hex color.",
                        )
                    })
                    .and_then(|c| {
                        validate_hex_color(
                            c,
                            "Each level requires a finite ratio, enabled boolean and hex color.",
                        )
                    })?;
                validated.push(FibonacciLevel {
                    ratio,
                    enabled,
                    color,
                });
            }
            validated
        }
        None => fallback.levels.clone(),
    };

    let bool_field = |key: &str, default_val: bool| -> Result<bool, IpcError> {
        match obj.get(key) {
            Some(v) => validate_bool(v, key),
            None => Ok(default_val),
        }
    };

    let use_single_color = bool_field("useSingleColor", fallback.use_single_color)?;
    let show_trendline = bool_field("showTrendline", fallback.show_trendline)?;
    let show_labels = bool_field("showLabels", fallback.show_labels)?;
    let show_prices = bool_field("showPrices", fallback.show_prices)?;
    let extend_left = bool_field("extendLeft", fallback.extend_left)?;
    let extend_right = bool_field("extendRight", fallback.extend_right)?;
    let reverse = bool_field("reverse", fallback.reverse)?;

    let single_color = match obj.get("singleColor") {
        Some(v) => validate_hex_color(v, "singleColor must be a 6-digit hex color.")?,
        None => fallback.single_color.to_ascii_lowercase(),
    };
    let line_width = match obj.get("lineWidth") {
        Some(v) => validate_int_in_range(v, 1, 4, "lineWidth must be an integer from 1 to 4.")?,
        None => fallback.line_width,
    };
    let background_opacity = match obj.get("backgroundOpacity") {
        Some(v) => {
            validate_finite_in_range(v, 0.0, 1.0, "backgroundOpacity must be between 0 and 1.0.")?
        }
        None => fallback.background_opacity,
    };
    let label_format = match obj.get("labelFormat") {
        Some(v) => match v.as_str() {
            Some("values") => FibonacciLabelFormat::Values,
            Some("percent") => FibonacciLabelFormat::Percent,
            _ => return Err(invalid_input("Invalid labelFormat.")),
        },
        None => fallback.label_format,
    };
    let label_align = match obj.get("labelAlign") {
        Some(v) => match v.as_str() {
            Some("left") => FibonacciLabelAlign::Left,
            Some("right") => FibonacciLabelAlign::Right,
            _ => return Err(invalid_input("Invalid labelAlign.")),
        },
        None => fallback.label_align,
    };

    Ok(FibonacciRetracementStyle {
        levels,
        use_single_color,
        single_color,
        line_width,
        background_opacity,
        show_trendline,
        show_labels,
        show_prices,
        label_format,
        label_align,
        extend_left,
        extend_right,
        reverse,
    })
}

fn validate_payload_for_type(
    drawing_type: DrawingType,
    points_val: Option<&Value>,
    style_val: Option<&Value>,
) -> Result<ValidatedDrawingPayload, IpcError> {
    let points_raw =
        points_val.ok_or_else(|| invalid_input("Drawing points must be a 2-element array."))?;

    match drawing_type {
        DrawingType::Rectangle => {
            let points = validate_drawing_points(points_raw)?;
            let style = validate_rectangle_style(style_val, &RectangleStyle::default())?;
            Ok(ValidatedDrawingPayload::Rectangle { points, style })
        }
        DrawingType::FibonacciRetracement => {
            let points = validate_drawing_points(points_raw)?;
            let style = validate_fibonacci_retracement_style(
                style_val,
                &FibonacciRetracementStyle::default(),
            )?;
            Ok(ValidatedDrawingPayload::FibonacciRetracement { points, style })
        }
        DrawingType::Ray => {
            let points = validate_ray_points(points_raw)?;
            let style = validate_ray_style(style_val, &RayStyle::default())?;
            Ok(ValidatedDrawingPayload::Ray { points, style })
        }
    }
}

pub fn validate_create_drawing_input(raw: &Value) -> Result<ValidatedCreateDrawing, IpcError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| invalid_input("Drawing payload must be a JSON object."))?;

    let instrument_raw = obj
        .get("instrument")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_input("instrument must be a non-empty string."))?;
    let instrument = validate_instrument_arg(instrument_raw)?;

    let type_str = obj.get("type").and_then(Value::as_str).unwrap_or("");
    let drawing_type = DrawingType::parse(type_str).ok_or_else(|| {
        invalid_input(format!(
            "Unsupported drawing type \"{type_str}\". Supported: rectangle, fibonacci_retracement, ray."
        ))
    })?;

    let payload = validate_payload_for_type(drawing_type, obj.get("points"), obj.get("style"))?;
    Ok(ValidatedCreateDrawing {
        instrument,
        payload,
    })
}

pub fn validate_update_drawing_input(
    raw: &Value,
    existing: &Drawing,
    updated_at: i64,
) -> Result<Drawing, IpcError> {
    let obj: &Map<String, Value> = raw
        .as_object()
        .ok_or_else(|| invalid_input("Update payload must be a JSON object."))?;

    let has_points = obj.contains_key("points");
    let has_style = obj.contains_key("style");
    if !has_points && !has_style {
        return Err(invalid_input(
            "At least one of \"points\" or \"style\" must be provided.",
        ));
    }

    match existing {
        Drawing::Rectangle {
            id,
            instrument,
            points: existing_points,
            style: existing_style,
            created_at,
            ..
        } => {
            let points = match obj.get("points") {
                Some(v) => validate_drawing_points(v)?,
                None => existing_points.clone(),
            };
            let style = validate_rectangle_style(obj.get("style"), existing_style)?;
            Ok(Drawing::Rectangle {
                id: id.clone(),
                instrument: instrument.clone(),
                points,
                style,
                created_at: *created_at,
                updated_at,
            })
        }
        Drawing::FibonacciRetracement {
            id,
            instrument,
            points: existing_points,
            style: existing_style,
            created_at,
            ..
        } => {
            let points = match obj.get("points") {
                Some(v) => validate_drawing_points(v)?,
                None => existing_points.clone(),
            };
            let style = validate_fibonacci_retracement_style(obj.get("style"), existing_style)?;
            Ok(Drawing::FibonacciRetracement {
                id: id.clone(),
                instrument: instrument.clone(),
                points,
                style,
                created_at: *created_at,
                updated_at,
            })
        }
        Drawing::Ray {
            id,
            instrument,
            points: existing_points,
            style: existing_style,
            created_at,
            ..
        } => {
            let points = match obj.get("points") {
                Some(v) => validate_ray_points(v)?,
                None => existing_points.clone(),
            };
            let style = validate_ray_style(obj.get("style"), existing_style)?;
            Ok(Drawing::Ray {
                id: id.clone(),
                instrument: instrument.clone(),
                points,
                style,
                created_at: *created_at,
                updated_at,
            })
        }
    }
}

/// Hydrates a persisted SQLite row using the same domain validator so stored records are
/// guaranteed to satisfy the IPC contract.
pub fn hydrate_drawing_row(
    id: String,
    instrument: String,
    drawing_type: &str,
    points_json: &str,
    style_json: &str,
    created_at: i64,
    updated_at: i64,
) -> Option<Drawing> {
    let dt = DrawingType::parse(drawing_type)?;
    let points_val: Value = serde_json::from_str(points_json).ok()?;
    let style_val: Value = serde_json::from_str(style_json).ok()?;
    let validated_instrument = validate_instrument_arg(&instrument).ok()?;
    let payload = validate_payload_for_type(dt, Some(&points_val), Some(&style_val)).ok()?;

    Some(
        ValidatedCreateDrawing {
            instrument: validated_instrument,
            payload,
        }
        .into_drawing(id, created_at, updated_at),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn validates_and_normalizes_rectangle_with_partial_style_and_rounded_anchors() {
        let validated = validate_create_drawing_input(&json!({
            "instrument": "  kraken:btc-usd ",
            "type": "rectangle",
            "points": [
                { "time": 1704067200.6, "price": 42000.5 },
                { "time": 1704153600.4, "price": 44500.25 }
            ],
            "style": {
                "borderColor": "#AABBCC",
                "borderWidth": 2.5
            }
        }))
        .unwrap();

        let drawing = validated.into_drawing("d1".to_string(), 1000, 1000);
        let serialized = serde_json::to_value(&drawing).unwrap();

        assert_eq!(serialized["id"], "d1");
        assert_eq!(serialized["instrument"], "KRAKEN:BTC/USD");
        assert_eq!(serialized["type"], "rectangle");
        assert_eq!(serialized["points"][0]["time"], 1704067201);
        assert_eq!(serialized["points"][1]["time"], 1704153600);
        assert_eq!(serialized["style"]["borderColor"], "#aabbcc");
        assert_eq!(serialized["style"]["borderWidth"], 2.5);
        assert_eq!(serialized["style"]["borderOpacity"], 1.0);
        assert_eq!(serialized["style"]["fillColor"], "#2962ff");
        assert_eq!(serialized["style"]["fillOpacity"], 0.2);
        assert_eq!(serialized["createdAt"], 1000);
        assert_eq!(serialized["updatedAt"], 1000);
    }

    #[test]
    fn validates_ray_distinct_anchors_after_rounding_and_allows_vertical_rays() {
        // Coincident after rounding -> rejected
        let err = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "ray",
            "points": [
                { "time": 1704067200.1, "price": 100.0 },
                { "time": 1704067200.0, "price": 100.0 }
            ]
        }))
        .unwrap_err();
        assert_eq!(err.code, IpcErrorCode::InvalidInput);

        // Vertical ray (same time, different price) -> allowed
        let vertical = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "ray",
            "points": [
                { "time": 1704067200, "price": 100.0 },
                { "time": 1704067200, "price": 400.0 }
            ],
            "style": { "color": "#FF00AA", "lineStyle": "dashed", "lineWidth": 3 }
        }))
        .unwrap();

        let drawing = vertical.into_drawing("r1".to_string(), 10, 10);
        assert_eq!(
            drawing,
            Drawing::Ray {
                id: "r1".to_string(),
                instrument: "KRAKEN:BTC/USD".to_string(),
                points: [
                    DrawingPoint {
                        time: 1704067200,
                        price: 100.0
                    },
                    DrawingPoint {
                        time: 1704067200,
                        price: 400.0
                    }
                ],
                style: RayStyle {
                    color: "#ff00aa".to_string(),
                    opacity: 1.0,
                    line_width: 3,
                    line_style: RayLineStyle::Dashed,
                },
                created_at: 10,
                updated_at: 10,
            }
        );

        // Non-integer lineWidth rejected for Ray
        let bad_width = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "ray",
            "points": [
                { "time": 1704067200, "price": 100.0 },
                { "time": 1704153600, "price": 400.0 }
            ],
            "style": { "lineWidth": 1.5 }
        }))
        .unwrap_err();
        assert_eq!(bad_width.code, IpcErrorCode::InvalidInput);
    }

    #[test]
    fn validates_fibonacci_style_limits_negative_ratios_and_24_levels() {
        let levels: Vec<Value> = (0..24)
            .map(|i| json!({ "ratio": (i as f64) - 12.0, "enabled": true, "color": "#AABBCC" }))
            .collect();

        let created = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "fibonacci_retracement",
            "points": [
                { "time": 1704067200, "price": 100.0 },
                { "time": 1704153600, "price": 400.0 }
            ],
            "style": { "levels": levels }
        }))
        .unwrap()
        .into_drawing("f1".to_string(), 100, 100);

        match &created {
            Drawing::FibonacciRetracement { style, .. } => {
                assert_eq!(style.levels.len(), 24);
                assert_eq!(style.levels[0].ratio, -12.0);
                assert_eq!(style.levels[0].color, "#aabbcc");
                assert_eq!(style.background_opacity, 0.12);
            }
            _ => panic!("expected fibonacci_retracement"),
        }

        // 25 levels rejected
        let mut too_many = levels;
        too_many.push(json!({ "ratio": 99.0, "enabled": true, "color": "#ffffff" }));
        let err = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "fibonacci_retracement",
            "points": [
                { "time": 1704067200, "price": 100.0 },
                { "time": 1704153600, "price": 400.0 }
            ],
            "style": { "levels": too_many }
        }))
        .unwrap_err();
        assert_eq!(err.code, IpcErrorCode::InvalidInput);

        validate_update_drawing_input(
            &json!({ "style": { "backgroundOpacity": 1.0 } }),
            &created,
            200,
        )
        .unwrap();
        let err_opacity = validate_update_drawing_input(
            &json!({ "style": { "backgroundOpacity": 1.01 } }),
            &created,
            200,
        )
        .unwrap_err();
        assert_eq!(err_opacity.code, IpcErrorCode::InvalidInput);
    }

    #[test]
    fn rejects_empty_update_payload_and_merges_partial_updates() {
        let existing = validate_create_drawing_input(&json!({
            "instrument": "KRAKEN:BTC/USD",
            "type": "rectangle",
            "points": [
                { "time": 1704067200, "price": 42000.0 },
                { "time": 1704240000, "price": 44500.0 }
            ]
        }))
        .unwrap()
        .into_drawing("d1".to_string(), 1000, 1000);

        assert_eq!(
            validate_update_drawing_input(&json!({}), &existing, 2000)
                .unwrap_err()
                .code,
            IpcErrorCode::InvalidInput
        );

        let updated = validate_update_drawing_input(
            &json!({ "style": { "borderColor": "#EF5350", "fillOpacity": 0.45 } }),
            &existing,
            2000,
        )
        .unwrap();

        match updated {
            Drawing::Rectangle {
                style,
                created_at,
                updated_at,
                ..
            } => {
                assert_eq!(style.border_color, "#ef5350");
                assert_eq!(style.border_opacity, 1.0);
                assert_eq!(style.fill_color, "#2962ff");
                assert_eq!(style.fill_opacity, 0.45);
                assert_eq!(created_at, 1000);
                assert_eq!(updated_at, 2000);
            }
            _ => panic!("expected rectangle"),
        }
    }
}
