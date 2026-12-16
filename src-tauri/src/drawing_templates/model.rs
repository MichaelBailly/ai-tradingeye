use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::drawings::model::{
    DrawingType, FibonacciRetracementStyle, RayStyle, RectangleStyle,
    validate_fibonacci_retracement_style, validate_ray_style, validate_rectangle_style,
};
use crate::ipc::{IpcError, IpcErrorCode};

/// Maximum JavaScript safe integer (`Number.MAX_SAFE_INTEGER`).
const MAX_SAFE_INT_I64: i64 = 9_007_199_254_740_991;
const MAX_SAFE_INT_F64: f64 = 9_007_199_254_740_991.0;

const RECTANGLE_STYLE_KEYS: &[&str] = &[
    "borderColor",
    "borderOpacity",
    "borderWidth",
    "fillColor",
    "fillOpacity",
];

const RAY_STYLE_KEYS: &[&str] = &["color", "opacity", "lineWidth", "lineStyle"];

const FIBONACCI_STYLE_KEYS: &[&str] = &[
    "levels",
    "useSingleColor",
    "singleColor",
    "lineWidth",
    "backgroundOpacity",
    "showTrendline",
    "showLabels",
    "showPrices",
    "labelFormat",
    "labelAlign",
    "extendLeft",
    "extendRight",
    "reverse",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum DrawingTemplateStyle {
    Rectangle(RectangleStyle),
    FibonacciRetracement(FibonacciRetracementStyle),
    Ray(RayStyle),
}

impl DrawingTemplateStyle {
    pub fn serialize_json(&self) -> Result<String, serde_json::Error> {
        match self {
            Self::Rectangle(style) => serde_json::to_string(style),
            Self::FibonacciRetracement(style) => serde_json::to_string(style),
            Self::Ray(style) => serde_json::to_string(style),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DrawingTemplate {
    #[serde(rename_all = "camelCase")]
    Rectangle {
        id: String,
        name: String,
        style: RectangleStyle,
        created_at: i64,
        updated_at: i64,
        revision: i64,
    },
    #[serde(rename_all = "camelCase")]
    FibonacciRetracement {
        id: String,
        name: String,
        style: FibonacciRetracementStyle,
        created_at: i64,
        updated_at: i64,
        revision: i64,
    },
    #[serde(rename_all = "camelCase")]
    Ray {
        id: String,
        name: String,
        style: RayStyle,
        created_at: i64,
        updated_at: i64,
        revision: i64,
    },
}

impl DrawingTemplate {
    pub fn id(&self) -> &str {
        match self {
            Self::Rectangle { id, .. }
            | Self::FibonacciRetracement { id, .. }
            | Self::Ray { id, .. } => id,
        }
    }

    pub const fn drawing_type(&self) -> DrawingType {
        match self {
            Self::Rectangle { .. } => DrawingType::Rectangle,
            Self::FibonacciRetracement { .. } => DrawingType::FibonacciRetracement,
            Self::Ray { .. } => DrawingType::Ray,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::Rectangle { name, .. }
            | Self::FibonacciRetracement { name, .. }
            | Self::Ray { name, .. } => name,
        }
    }

    pub fn revision(&self) -> i64 {
        match self {
            Self::Rectangle { revision, .. }
            | Self::FibonacciRetracement { revision, .. }
            | Self::Ray { revision, .. } => *revision,
        }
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
pub struct DrawingTemplatesResponse {
    #[serde(rename = "type")]
    pub drawing_type: DrawingType,
    pub templates: Vec<DrawingTemplate>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidatedCreateDrawingTemplate {
    pub drawing_type: DrawingType,
    pub name: String,
    pub normalized_name: String,
    pub style: DrawingTemplateStyle,
}

impl ValidatedCreateDrawingTemplate {
    pub fn into_template(
        self,
        id: String,
        created_at: i64,
        updated_at: i64,
        revision: i64,
    ) -> DrawingTemplate {
        build_template(
            self.drawing_type,
            id,
            self.name,
            self.style,
            created_at,
            updated_at,
            revision,
        )
    }
}

pub fn build_template(
    drawing_type: DrawingType,
    id: String,
    name: String,
    style: DrawingTemplateStyle,
    created_at: i64,
    updated_at: i64,
    revision: i64,
) -> DrawingTemplate {
    match (drawing_type, style) {
        (DrawingType::Rectangle, DrawingTemplateStyle::Rectangle(style)) => {
            DrawingTemplate::Rectangle {
                id,
                name,
                style,
                created_at,
                updated_at,
                revision,
            }
        }
        (DrawingType::FibonacciRetracement, DrawingTemplateStyle::FibonacciRetracement(style)) => {
            DrawingTemplate::FibonacciRetracement {
                id,
                name,
                style,
                created_at,
                updated_at,
                revision,
            }
        }
        (DrawingType::Ray, DrawingTemplateStyle::Ray(style)) => DrawingTemplate::Ray {
            id,
            name,
            style,
            created_at,
            updated_at,
            revision,
        },
        _ => unreachable!("DrawingTemplateStyle must match DrawingType"),
    }
}

fn invalid_input(message: impl Into<String>) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidInput, message)
}

pub fn validate_drawing_type_arg(raw: &str) -> Result<DrawingType, IpcError> {
    DrawingType::parse(raw)
        .ok_or_else(|| invalid_input("A supported Drawing Template type is required."))
}

pub fn validate_template_id(raw: &str) -> Result<&str, IpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("Missing Drawing Template ID."));
    }
    Ok(trimmed)
}

pub fn validate_template_name(raw: &str) -> Result<(String, String), IpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("Drawing Template name must not be empty."));
    }
    Ok((trimmed.to_string(), trimmed.to_lowercase()))
}

pub fn validate_template_revision(raw: &Value) -> Result<i64, IpcError> {
    let err = || invalid_input("A loaded Drawing Template revision is required.");
    if let Some(n) = raw.as_i64() {
        if (1..=MAX_SAFE_INT_I64).contains(&n) {
            return Ok(n);
        }
        return Err(err());
    }
    if let Some(n) = raw.as_u64() {
        if n >= 1 && n <= MAX_SAFE_INT_I64 as u64 {
            return Ok(n as i64);
        }
        return Err(err());
    }
    if let Some(f) = raw.as_f64()
        && f.is_finite()
        && f.fract() == 0.0
        && (1.0..=MAX_SAFE_INT_F64).contains(&f)
    {
        return Ok(f as i64);
    }
    Err(err())
}

fn expected_style_keys(drawing_type: DrawingType) -> &'static [&'static str] {
    match drawing_type {
        DrawingType::Rectangle => RECTANGLE_STYLE_KEYS,
        DrawingType::FibonacciRetracement => FIBONACCI_STYLE_KEYS,
        DrawingType::Ray => RAY_STYLE_KEYS,
    }
}

pub fn validate_complete_style_for_type(
    drawing_type: DrawingType,
    raw_style: &Value,
) -> Result<DrawingTemplateStyle, IpcError> {
    let Some(obj) = raw_style.as_object() else {
        return Err(invalid_input(
            "Complete Drawing Template style settings are required.",
        ));
    };

    let expected = expected_style_keys(drawing_type);
    let missing_or_null = expected
        .iter()
        .any(|key| matches!(obj.get(*key), None | Some(Value::Null)));
    let has_unexpected = obj.keys().any(|key| !expected.contains(&key.as_str()));

    if missing_or_null || has_unexpected {
        return Err(invalid_input(
            "Complete, compatible Drawing Template style settings are required.",
        ));
    }

    match drawing_type {
        DrawingType::Rectangle => {
            let style = validate_rectangle_style(Some(raw_style), &RectangleStyle::default())?;
            Ok(DrawingTemplateStyle::Rectangle(style))
        }
        DrawingType::FibonacciRetracement => {
            let style = validate_fibonacci_retracement_style(
                Some(raw_style),
                &FibonacciRetracementStyle::default(),
            )?;
            Ok(DrawingTemplateStyle::FibonacciRetracement(style))
        }
        DrawingType::Ray => {
            let style = validate_ray_style(Some(raw_style), &RayStyle::default())?;
            Ok(DrawingTemplateStyle::Ray(style))
        }
    }
}

pub fn validate_create_drawing_template_input(
    raw: &Value,
) -> Result<ValidatedCreateDrawingTemplate, IpcError> {
    let Some(obj) = raw.as_object() else {
        return Err(invalid_input(
            "Drawing Template payload must be a JSON object.",
        ));
    };

    let drawing_type = obj
        .get("type")
        .and_then(Value::as_str)
        .and_then(DrawingType::parse)
        .ok_or_else(|| invalid_input("Unsupported Drawing Template type."))?;

    let raw_name = obj
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid_input("Drawing Template name must not be empty."))?;
    let (name, normalized_name) = validate_template_name(raw_name)?;

    if obj
        .keys()
        .any(|key| !matches!(key.as_str(), "type" | "name" | "style"))
    {
        return Err(invalid_input(
            "Drawing Templates accept only type, name and complete style settings.",
        ));
    }

    let raw_style = obj
        .get("style")
        .ok_or_else(|| invalid_input("Complete Drawing Template style settings are required."))?;
    let style = validate_complete_style_for_type(drawing_type, raw_style)?;

    Ok(ValidatedCreateDrawingTemplate {
        drawing_type,
        name,
        normalized_name,
        style,
    })
}

pub fn hydrate_drawing_template_row(
    id: String,
    raw_type: &str,
    raw_name: String,
    style_json: &str,
    created_at: i64,
    updated_at: i64,
    revision: i64,
) -> Result<DrawingTemplate, IpcError> {
    let drawing_type = DrawingType::parse(raw_type)
        .ok_or_else(|| IpcError::storage_failure("Invalid stored Drawing Template."))?;
    let (name, _) = validate_template_name(&raw_name)
        .map_err(|_| IpcError::storage_failure("Invalid stored Drawing Template."))?;
    let parsed_style: Value = serde_json::from_str(style_json)
        .map_err(|_| IpcError::storage_failure("Invalid stored Drawing Template."))?;
    let style = validate_complete_style_for_type(drawing_type, &parsed_style)
        .map_err(|_| IpcError::storage_failure("Invalid stored Drawing Template."))?;
    if !(1..=MAX_SAFE_INT_I64).contains(&revision) {
        return Err(IpcError::storage_failure(
            "Invalid stored Drawing Template.",
        ));
    }
    Ok(build_template(
        drawing_type,
        id,
        name,
        style,
        created_at,
        updated_at,
        revision,
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn rectangle_style_json() -> Value {
        json!({
            "borderColor": "#AB47BC",
            "borderOpacity": 0.85,
            "borderWidth": 3,
            "fillColor": "#26C6DA",
            "fillOpacity": 0.4
        })
    }

    fn ray_style_json() -> Value {
        json!({
            "color": "#FF9800",
            "opacity": 0.9,
            "lineWidth": 2,
            "lineStyle": "dashed"
        })
    }

    fn fibonacci_style_json() -> Value {
        serde_json::to_value(FibonacciRetracementStyle::default()).unwrap()
    }

    #[test]
    fn validates_and_normalizes_create_inputs_for_all_supported_drawing_types() {
        let rect = validate_create_drawing_template_input(&json!({
            "type": "rectangle",
            "name": "  Support Zone  ",
            "style": rectangle_style_json()
        }))
        .unwrap();
        assert_eq!(rect.drawing_type, DrawingType::Rectangle);
        assert_eq!(rect.name, "Support Zone");
        assert_eq!(rect.normalized_name, "support zone");
        assert_eq!(
            rect.style,
            DrawingTemplateStyle::Rectangle(RectangleStyle {
                border_color: "#ab47bc".to_string(),
                border_opacity: 0.85,
                border_width: 3.0,
                fill_color: "#26c6da".to_string(),
                fill_opacity: 0.4,
            })
        );

        let ray = validate_create_drawing_template_input(&json!({
            "type": "ray",
            "name": "Trend Ray",
            "style": ray_style_json()
        }))
        .unwrap();
        assert_eq!(ray.drawing_type, DrawingType::Ray);
        assert_eq!(ray.name, "Trend Ray");
        assert_eq!(ray.normalized_name, "trend ray");

        let fib = validate_create_drawing_template_input(&json!({
            "type": "fibonacci_retracement",
            "name": "Extensions",
            "style": fibonacci_style_json()
        }))
        .unwrap();
        assert_eq!(fib.drawing_type, DrawingType::FibonacciRetracement);
        assert_eq!(fib.name, "Extensions");
        assert_eq!(fib.normalized_name, "extensions");
    }

    #[test]
    fn rejects_incomplete_incompatible_extra_field_and_coordinate_bearing_payloads() {
        let invalid_cases = vec![
            json!(null),
            json!([]),
            json!({ "type": "rectangle", "name": "   ", "style": rectangle_style_json() }),
            json!({ "type": "trendline", "name": "Support", "style": rectangle_style_json() }),
            json!({ "type": "rectangle", "name": "Support", "style": {} }),
            json!({ "type": "rectangle", "name": "Support" }),
            json!({ "type": "rectangle", "name": "Support", "style": fibonacci_style_json() }),
            json!({ "type": "fibonacci_retracement", "name": "Support", "style": rectangle_style_json() }),
            json!({ "type": "rectangle", "name": "Support", "style": rectangle_style_json(), "points": [] }),
            json!({ "type": "rectangle", "name": "Support", "style": rectangle_style_json(), "instrument": "KRAKEN:BTC/USD" }),
            json!({ "type": "rectangle", "name": "Support", "style": {
                "borderColor": "#ab47bc",
                "borderOpacity": 0.85,
                "borderWidth": 3,
                "fillColor": "#26c6da",
                "fillOpacity": 0.4,
                "extra": true
            }}),
            json!({ "type": "rectangle", "name": "Support", "style": {
                "borderColor": "#ab47bc",
                "borderOpacity": null,
                "borderWidth": 3,
                "fillColor": "#26c6da",
                "fillOpacity": 0.4
            }}),
            json!({ "type": "rectangle", "name": "Support", "style": {
                "borderColor": "#ab47bc",
                "borderOpacity": 2.0,
                "borderWidth": 3,
                "fillColor": "#26c6da",
                "fillOpacity": 0.4
            }}),
        ];

        for case in invalid_cases {
            let err = validate_create_drawing_template_input(&case).unwrap_err();
            assert_eq!(err.code, IpcErrorCode::InvalidInput, "case: {case}");
        }
    }

    #[test]
    fn validates_template_revisions_as_positive_js_safe_integers() {
        assert_eq!(validate_template_revision(&json!(1)).unwrap(), 1);
        assert_eq!(
            validate_template_revision(&json!(MAX_SAFE_INT_I64)).unwrap(),
            MAX_SAFE_INT_I64
        );

        for invalid in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!("1"),
            json!(null),
            json!(MAX_SAFE_INT_I64 + 1),
        ] {
            let err = validate_template_revision(&invalid).unwrap_err();
            assert_eq!(err.code, IpcErrorCode::InvalidInput, "invalid: {invalid}");
        }
    }

    #[test]
    fn serializes_drawing_template_and_response_in_camel_case_matching_ipc_contract() {
        let validated = validate_create_drawing_template_input(&json!({
            "type": "rectangle",
            "name": "Support",
            "style": rectangle_style_json()
        }))
        .unwrap();
        let template = validated.into_template("tpl-1".to_string(), 1000, 2000, 1);
        let response = DrawingTemplatesResponse {
            drawing_type: DrawingType::Rectangle,
            templates: vec![template],
        };

        let serialized = serde_json::to_value(&response).unwrap();
        assert_eq!(serialized["type"], "rectangle");
        assert_eq!(serialized["templates"][0]["id"], "tpl-1");
        assert_eq!(serialized["templates"][0]["type"], "rectangle");
        assert_eq!(serialized["templates"][0]["name"], "Support");
        assert_eq!(serialized["templates"][0]["createdAt"], 1000);
        assert_eq!(serialized["templates"][0]["updatedAt"], 2000);
        assert_eq!(serialized["templates"][0]["revision"], 1);
        assert_eq!(
            serialized["templates"][0]["style"]["borderColor"],
            "#ab47bc"
        );
    }
}
