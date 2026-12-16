use rusqlite::{Error as SqliteError, ErrorCode, OptionalExtension, ffi, params};
use serde_json::Value;
use uuid::Uuid;

use crate::drawing_templates::model::{
    DrawingTemplate, DrawingTemplatesResponse, build_template, hydrate_drawing_template_row,
    validate_complete_style_for_type, validate_create_drawing_template_input,
    validate_drawing_type_arg, validate_template_id, validate_template_name,
    validate_template_revision,
};
use crate::drawings::model::DrawingType;
use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::now_millis;
use crate::persistence::{DatabaseWorker, PersistenceError};

const NAME_CONFLICT_MESSAGE: &str =
    "A Drawing Template with this name already exists for this Drawing type. Choose another name.";
const REVISION_CONFLICT_MESSAGE: &str = "Drawing Template changed. Refresh templates and retry.";
const NOT_FOUND_MESSAGE: &str = "Drawing Template no longer exists. Refresh templates and retry.";

fn is_unique_constraint_violation(err: &SqliteError) -> bool {
    matches!(
        err,
        SqliteError::SqliteFailure(sqlite_err, _)
            if sqlite_err.code == ErrorCode::ConstraintViolation
                && (sqlite_err.extended_code == ffi::SQLITE_CONSTRAINT_UNIQUE
                    || sqlite_err.extended_code == ffi::SQLITE_CONSTRAINT_PRIMARYKEY)
    )
}

#[derive(Clone, Debug)]
pub struct DrawingTemplateService {
    db: DatabaseWorker,
}

impl DrawingTemplateService {
    pub fn new(db: DatabaseWorker) -> Self {
        Self { db }
    }

    pub async fn list_drawing_templates(
        &self,
        raw_type: &str,
    ) -> Result<DrawingTemplatesResponse, IpcError> {
        let drawing_type = validate_drawing_type_arg(raw_type)?;
        let query_type = drawing_type.as_str().to_string();

        let templates = self
            .db
            .execute(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, type, name, style, created_at, updated_at, revision
                         FROM drawing_templates
                         WHERE type = ?1
                         ORDER BY normalized_name ASC, id ASC",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let rows = stmt
                    .query_map(params![query_type], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, i64>(5)?,
                            row.get::<_, i64>(6)?,
                        ))
                    })
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let mut collected = Vec::new();
                for row in rows {
                    collected.push(row.map_err(|_| PersistenceError::QueryFailed)?);
                }
                Ok(collected)
            })
            .await?;

        let mut hydrated = Vec::with_capacity(templates.len());
        for (id, row_type, name, style_json, created_at, updated_at, revision) in templates {
            hydrated.push(hydrate_drawing_template_row(
                id,
                &row_type,
                name,
                &style_json,
                created_at,
                updated_at,
                revision,
            )?);
        }

        Ok(DrawingTemplatesResponse {
            drawing_type,
            templates: hydrated,
        })
    }

    pub async fn create_drawing_template(
        &self,
        raw_input: Value,
    ) -> Result<DrawingTemplate, IpcError> {
        let validated = validate_create_drawing_template_input(&raw_input)?;
        let normalized_name = validated.normalized_name.clone();
        let id = Uuid::new_v4().to_string();
        let timestamp = now_millis();
        let template = validated.into_template(id, timestamp, timestamp, 1);

        let style_json = template
            .serialize_style()
            .map_err(|_| IpcError::internal("Failed to serialize Drawing Template style."))?;
        let row_id = template.id().to_string();
        let row_type = template.drawing_type().as_str().to_string();
        let row_name = template.name().to_string();

        self.db
            .transaction(move |tx| {
                let inserted = tx.execute(
                    "INSERT INTO drawing_templates
                        (id, type, name, normalized_name, style, created_at, updated_at, revision)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)",
                    params![
                        row_id,
                        row_type,
                        row_name,
                        normalized_name,
                        style_json,
                        timestamp,
                        timestamp
                    ],
                );
                match inserted {
                    Ok(_) => Ok(Ok(template)),
                    Err(err) if is_unique_constraint_violation(&err) => Ok(Err(IpcError::new(
                        IpcErrorCode::TemplateNameConflict,
                        NAME_CONFLICT_MESSAGE,
                    ))),
                    Err(_) => Err(PersistenceError::QueryFailed),
                }
            })
            .await?
    }

    /// Rename is name-only and increments revision without an expected-revision predicate.
    pub async fn rename_drawing_template(
        &self,
        raw_id: &str,
        raw_name: &str,
    ) -> Result<DrawingTemplate, IpcError> {
        let id = validate_template_id(raw_id)?.to_string();
        let (name, normalized_name) = validate_template_name(raw_name)?;
        let updated_at = now_millis();

        self.db
            .transaction(move |tx| {
                let updated = tx.query_row(
                    "UPDATE drawing_templates
                     SET name = ?1, normalized_name = ?2, updated_at = ?3, revision = revision + 1
                     WHERE id = ?4
                     RETURNING id, type, name, style, created_at, updated_at, revision",
                    params![name, normalized_name, updated_at, id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, i64>(5)?,
                            row.get::<_, i64>(6)?,
                        ))
                    },
                );

                match updated.optional() {
                    Ok(Some((
                        row_id,
                        row_type,
                        row_name,
                        style_json,
                        created_at,
                        row_updated_at,
                        revision,
                    ))) => Ok(hydrate_drawing_template_row(
                        row_id,
                        &row_type,
                        row_name,
                        &style_json,
                        created_at,
                        row_updated_at,
                        revision,
                    )),
                    Ok(None) => Ok(Err(IpcError::new(
                        IpcErrorCode::NotFound,
                        "Drawing Template no longer exists. Refresh templates before retrying.",
                    ))),
                    Err(err) if is_unique_constraint_violation(&err) => Ok(Err(IpcError::new(
                        IpcErrorCode::TemplateNameConflict,
                        NAME_CONFLICT_MESSAGE,
                    ))),
                    Err(_) => Err(PersistenceError::QueryFailed),
                }
            })
            .await?
    }

    /// Overwrite validates the complete style against the stored template's Drawing type and
    /// atomically verifies the supplied revision before incrementing it.
    pub async fn overwrite_drawing_template(
        &self,
        raw_id: &str,
        raw_revision: Value,
        raw_style: Value,
    ) -> Result<DrawingTemplate, IpcError> {
        let id = validate_template_id(raw_id)?.to_string();
        let revision = validate_template_revision(&raw_revision)?;
        let updated_at = now_millis();

        self.db
            .transaction(move |tx| {
                let existing: Option<(String, String, i64)> = tx
                    .query_row(
                        "SELECT type, name, created_at
                         FROM drawing_templates
                         WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .optional()
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let Some((row_type, row_name, created_at)) = existing else {
                    return Ok(Err(IpcError::new(
                        IpcErrorCode::NotFound,
                        NOT_FOUND_MESSAGE,
                    )));
                };

                let Some(drawing_type) = DrawingType::parse(&row_type) else {
                    return Ok(Err(IpcError::storage_failure(
                        "Invalid stored Drawing Template.",
                    )));
                };

                let validated_style =
                    match validate_complete_style_for_type(drawing_type, &raw_style) {
                        Ok(style) => style,
                        Err(err) => return Ok(Err(err)),
                    };

                let style_json = match validated_style.serialize_json() {
                    Ok(json) => json,
                    Err(_) => {
                        return Ok(Err(IpcError::internal(
                            "Failed to serialize Drawing Template style.",
                        )));
                    }
                };

                let next_revision = revision + 1;
                let changed = tx
                    .execute(
                        "UPDATE drawing_templates
                         SET style = ?1, updated_at = ?2, revision = ?3
                         WHERE id = ?4 AND revision = ?5",
                        params![style_json, updated_at, next_revision, id, revision],
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                if changed == 0 {
                    return Ok(Err(IpcError::new(
                        IpcErrorCode::TemplateRevisionConflict,
                        REVISION_CONFLICT_MESSAGE,
                    )));
                }

                Ok(Ok(build_template(
                    drawing_type,
                    id,
                    row_name,
                    validated_style,
                    created_at,
                    updated_at,
                    next_revision,
                )))
            })
            .await?
    }

    /// Delete atomically checks the supplied revision. Unlike Drawing deletion, missing
    /// templates return `not_found`.
    pub async fn delete_drawing_template(
        &self,
        raw_id: &str,
        raw_revision: Value,
    ) -> Result<(), IpcError> {
        let id = validate_template_id(raw_id)?.to_string();
        let revision = validate_template_revision(&raw_revision)?;

        self.db
            .transaction(move |tx| {
                let changed = tx
                    .execute(
                        "DELETE FROM drawing_templates
                         WHERE id = ?1 AND revision = ?2",
                        params![id, revision],
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                if changed > 0 {
                    return Ok(Ok(()));
                }

                let exists: Option<String> = tx
                    .query_row(
                        "SELECT id FROM drawing_templates WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|_| PersistenceError::QueryFailed)?;

                if exists.is_some() {
                    Ok(Err(IpcError::new(
                        IpcErrorCode::TemplateRevisionConflict,
                        REVISION_CONFLICT_MESSAGE,
                    )))
                } else {
                    Ok(Err(IpcError::new(
                        IpcErrorCode::NotFound,
                        NOT_FOUND_MESSAGE,
                    )))
                }
            })
            .await?
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tempfile::tempdir;

    use super::*;
    use crate::drawings::model::{
        FibonacciLabelAlign, FibonacciLabelFormat, FibonacciLevel, FibonacciRetracementStyle,
        RayLineStyle, RayStyle, RectangleStyle,
    };

    fn rect_style() -> Value {
        json!({
            "borderColor": "#ab47bc",
            "borderOpacity": 0.85,
            "borderWidth": 3,
            "fillColor": "#26c6da",
            "fillOpacity": 0.4
        })
    }

    fn ray_style() -> Value {
        json!({
            "color": "#ff9800",
            "opacity": 0.9,
            "lineWidth": 2,
            "lineStyle": "dashed"
        })
    }

    fn fib_style() -> Value {
        serde_json::to_value(FibonacciRetracementStyle {
            levels: vec![
                FibonacciLevel {
                    ratio: -0.75,
                    enabled: false,
                    color: "#123456".to_string(),
                },
                FibonacciLevel {
                    ratio: 2.5,
                    enabled: true,
                    color: "#abcdef".to_string(),
                },
            ],
            use_single_color: true,
            single_color: "#ab47bc".to_string(),
            line_width: 4,
            background_opacity: 0.37,
            show_trendline: false,
            show_labels: false,
            show_prices: false,
            label_format: FibonacciLabelFormat::Percent,
            label_align: FibonacciLabelAlign::Right,
            extend_left: true,
            extend_right: true,
            reverse: true,
        })
        .unwrap()
    }

    #[tokio::test]
    async fn persists_all_supported_template_types_across_database_reopen_with_ordering() {
        let dir = tempdir().unwrap();

        let (rect_b_id, rect_a_id, ray_id, fib_id) = {
            let db = DatabaseWorker::open(dir.path()).unwrap();
            let service = DrawingTemplateService::new(db);

            let rect_b = service
                .create_drawing_template(json!({
                    "type": "rectangle",
                    "name": "  Zone B  ",
                    "style": rect_style()
                }))
                .await
                .unwrap();
            assert_eq!(rect_b.name(), "Zone B");
            assert_eq!(rect_b.revision(), 1);

            let rect_a = service
                .create_drawing_template(json!({
                    "type": "rectangle",
                    "name": "alpha Zone",
                    "style": rect_style()
                }))
                .await
                .unwrap();

            let ray = service
                .create_drawing_template(json!({
                    "type": "ray",
                    "name": "Zone B",
                    "style": ray_style()
                }))
                .await
                .unwrap();

            let fib = service
                .create_drawing_template(json!({
                    "type": "fibonacci_retracement",
                    "name": "Zone B",
                    "style": fib_style()
                }))
                .await
                .unwrap();

            (
                rect_b.id().to_string(),
                rect_a.id().to_string(),
                ray.id().to_string(),
                fib.id().to_string(),
            )
        };

        // Reopen SQLite from the same directory to verify durable persistence
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingTemplateService::new(db);

        let rects = service.list_drawing_templates("rectangle").await.unwrap();
        assert_eq!(rects.drawing_type, DrawingType::Rectangle);
        assert_eq!(rects.templates.len(), 2);
        // Ordered by normalized_name ASC, id ASC ("alpha zone" before "zone b")
        assert_eq!(rects.templates[0].id(), rect_a_id);
        assert_eq!(rects.templates[1].id(), rect_b_id);

        let rays = service.list_drawing_templates("ray").await.unwrap();
        assert_eq!(rays.templates.len(), 1);
        assert_eq!(rays.templates[0].id(), ray_id);
        match &rays.templates[0] {
            DrawingTemplate::Ray { style, .. } => {
                assert_eq!(
                    style,
                    &RayStyle {
                        color: "#ff9800".to_string(),
                        opacity: 0.9,
                        line_width: 2,
                        line_style: RayLineStyle::Dashed,
                    }
                );
            }
            other => panic!("expected Ray template, got {other:?}"),
        }

        let fibs = service
            .list_drawing_templates("fibonacci_retracement")
            .await
            .unwrap();
        assert_eq!(fibs.templates.len(), 1);
        assert_eq!(fibs.templates[0].id(), fib_id);
    }

    #[tokio::test]
    async fn enforces_trimmed_case_insensitive_per_type_name_uniqueness_and_self_rename() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingTemplateService::new(db);

        let support = service
            .create_drawing_template(json!({
                "type": "rectangle",
                "name": "  Support  ",
                "style": rect_style()
            }))
            .await
            .unwrap();

        // Duplicate name (case/whitespace variation) in same type -> TemplateNameConflict
        let dup = service
            .create_drawing_template(json!({
                "type": "rectangle",
                "name": " sUPPort ",
                "style": rect_style()
            }))
            .await
            .unwrap_err();
        assert_eq!(dup.code, IpcErrorCode::TemplateNameConflict);

        // Same name in another type is permitted
        let fib_support = service
            .create_drawing_template(json!({
                "type": "fibonacci_retracement",
                "name": "Support",
                "style": fib_style()
            }))
            .await
            .unwrap();
        assert_eq!(fib_support.name(), "Support");

        // Self-rename (display casing change) succeeds and increments revision
        let casing = service
            .rename_drawing_template(support.id(), "  sUPPort ")
            .await
            .unwrap();
        assert_eq!(casing.name(), "sUPPort");
        assert_eq!(casing.revision(), 2);

        // Renaming another template onto an existing normalized name conflicts
        let resistance = service
            .create_drawing_template(json!({
                "type": "rectangle",
                "name": "Resistance",
                "style": rect_style()
            }))
            .await
            .unwrap();
        let rename_conflict = service
            .rename_drawing_template(resistance.id(), "SUPPORT")
            .await
            .unwrap_err();
        assert_eq!(rename_conflict.code, IpcErrorCode::TemplateNameConflict);
    }

    #[tokio::test]
    async fn rename_increments_revision_and_atomic_overwrite_and_delete_reject_stale_revisions() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingTemplateService::new(db);

        let created = service
            .create_drawing_template(json!({
                "type": "rectangle",
                "name": "Support",
                "style": rect_style()
            }))
            .await
            .unwrap();
        assert_eq!(created.revision(), 1);

        // Rename increments revision to 2 without requiring expected revision
        let renamed = service
            .rename_drawing_template(created.id(), "Long-term Support")
            .await
            .unwrap();
        assert_eq!(renamed.name(), "Long-term Support");
        assert_eq!(renamed.revision(), 2);

        // Stale overwrite with revision 1 -> TemplateRevisionConflict
        let new_style = json!({
            "borderColor": "#123456",
            "borderOpacity": 0.5,
            "borderWidth": 4,
            "fillColor": "#654321",
            "fillOpacity": 0.2
        });
        let stale_overwrite = service
            .overwrite_drawing_template(created.id(), json!(1), new_style.clone())
            .await
            .unwrap_err();
        assert_eq!(stale_overwrite.code, IpcErrorCode::TemplateRevisionConflict);

        // Stale delete with revision 1 -> TemplateRevisionConflict
        let stale_delete = service
            .delete_drawing_template(created.id(), json!(1))
            .await
            .unwrap_err();
        assert_eq!(stale_delete.code, IpcErrorCode::TemplateRevisionConflict);

        // Overwrite with refreshed revision 2 succeeds and increments revision to 3
        let overwritten = service
            .overwrite_drawing_template(created.id(), json!(2), new_style)
            .await
            .unwrap();
        assert_eq!(overwritten.revision(), 3);
        assert_eq!(overwritten.name(), "Long-term Support");
        match overwritten {
            DrawingTemplate::Rectangle { style, .. } => {
                assert_eq!(
                    style,
                    RectangleStyle {
                        border_color: "#123456".to_string(),
                        border_opacity: 0.5,
                        border_width: 4.0,
                        fill_color: "#654321".to_string(),
                        fill_opacity: 0.2,
                    }
                );
            }
            other => panic!("expected Rectangle template, got {other:?}"),
        }

        // Delete with current revision 3 succeeds
        service
            .delete_drawing_template(created.id(), json!(3))
            .await
            .unwrap();

        // Subsequent overwrite/delete/rename on missing ID report NotFound
        assert_eq!(
            service
                .delete_drawing_template(created.id(), json!(3))
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::NotFound
        );
        assert_eq!(
            service
                .overwrite_drawing_template(created.id(), json!(3), rect_style())
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::NotFound
        );
        assert_eq!(
            service
                .rename_drawing_template(created.id(), "Ghost")
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::NotFound
        );
    }

    #[tokio::test]
    async fn rejects_mismatched_style_on_overwrite_without_mutating_template() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingTemplateService::new(db);

        let created = service
            .create_drawing_template(json!({
                "type": "rectangle",
                "name": "Support",
                "style": rect_style()
            }))
            .await
            .unwrap();

        let err = service
            .overwrite_drawing_template(created.id(), json!(1), ray_style())
            .await
            .unwrap_err();
        assert_eq!(err.code, IpcErrorCode::InvalidInput);

        let listed = service.list_drawing_templates("rectangle").await.unwrap();
        assert_eq!(listed.templates, vec![created]);
    }
}
