use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use uuid::Uuid;

use crate::drawings::model::{
    Drawing, DrawingsResponse, hydrate_drawing_row, validate_create_drawing_input,
    validate_drawing_id, validate_instrument_arg, validate_update_drawing_input,
};
use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::now_millis;
use crate::persistence::{DatabaseWorker, PersistenceError};

#[derive(Clone, Debug)]
pub struct DrawingService {
    db: DatabaseWorker,
}

impl DrawingService {
    pub fn new(db: DatabaseWorker) -> Self {
        Self { db }
    }

    pub async fn list_drawings(&self, raw_instrument: &str) -> Result<DrawingsResponse, IpcError> {
        let instrument = validate_instrument_arg(raw_instrument)?;
        let query_instrument = instrument.clone();

        let drawings = self
            .db
            .execute(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, instrument, type, points, style, created_at, updated_at
                         FROM drawings
                         WHERE instrument = ?1
                         ORDER BY created_at ASC, id ASC",
                    )
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let rows = stmt
                    .query_map(params![query_instrument], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, i64>(5)?,
                            row.get::<_, i64>(6)?,
                        ))
                    })
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let mut result = Vec::new();
                for row in rows {
                    let (id, inst, drawing_type, points_json, style_json, created_at, updated_at) =
                        row.map_err(|_| PersistenceError::QueryFailed)?;
                    if let Some(drawing) = hydrate_drawing_row(
                        id,
                        inst,
                        &drawing_type,
                        &points_json,
                        &style_json,
                        created_at,
                        updated_at,
                    ) {
                        result.push(drawing);
                    }
                }
                Ok(result)
            })
            .await?;

        Ok(DrawingsResponse {
            instrument,
            drawings,
        })
    }

    pub async fn create_drawing(&self, raw_input: Value) -> Result<Drawing, IpcError> {
        let validated = validate_create_drawing_input(&raw_input)?;
        let id = Uuid::new_v4().to_string();
        let timestamp = now_millis();
        let drawing = validated.into_drawing(id, timestamp, timestamp);

        let points_json = drawing
            .serialize_points()
            .map_err(|_| IpcError::internal("Failed to serialize drawing points."))?;
        let style_json = drawing
            .serialize_style()
            .map_err(|_| IpcError::internal("Failed to serialize drawing style."))?;

        let row_id = drawing.id().to_string();
        let row_instrument = drawing.instrument().to_string();
        let row_type = drawing.drawing_type().as_str().to_string();

        self.db
            .transaction(move |tx| {
                tx.execute(
                    "INSERT INTO drawings (id, instrument, type, points, style, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        row_id,
                        row_instrument,
                        row_type,
                        points_json,
                        style_json,
                        timestamp,
                        timestamp
                    ],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;
                Ok(())
            })
            .await?;

        Ok(drawing)
    }

    pub async fn update_drawing(
        &self,
        raw_id: &str,
        raw_input: Value,
    ) -> Result<Drawing, IpcError> {
        let id = validate_drawing_id(raw_id)?.to_string();
        let updated_at = now_millis();

        self.db
            .transaction(move |tx| {
                let row: Option<(String, String, String, String, String, i64, i64)> = tx
                    .query_row(
                        "SELECT id, instrument, type, points, style, created_at, updated_at
                         FROM drawings
                         WHERE id = ?1",
                        params![id],
                        |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                                row.get(5)?,
                                row.get(6)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|_| PersistenceError::QueryFailed)?;

                let Some((
                    row_id,
                    inst,
                    drawing_type,
                    points_json,
                    style_json,
                    created_at,
                    existing_updated_at,
                )) = row
                else {
                    return Ok(Err(IpcError::new(
                        IpcErrorCode::NotFound,
                        "Drawing not found.",
                    )));
                };

                let Some(existing) = hydrate_drawing_row(
                    row_id.clone(),
                    inst,
                    &drawing_type,
                    &points_json,
                    &style_json,
                    created_at,
                    existing_updated_at,
                ) else {
                    return Ok(Err(IpcError::new(
                        IpcErrorCode::NotFound,
                        "Drawing not found.",
                    )));
                };

                let updated = match validate_update_drawing_input(&raw_input, &existing, updated_at)
                {
                    Ok(drawing) => drawing,
                    Err(err) => return Ok(Err(err)),
                };

                let next_points_json = match updated.serialize_points() {
                    Ok(v) => v,
                    Err(_) => {
                        return Ok(Err(IpcError::internal(
                            "Failed to serialize drawing points.",
                        )));
                    }
                };
                let next_style_json = match updated.serialize_style() {
                    Ok(v) => v,
                    Err(_) => {
                        return Ok(Err(IpcError::internal(
                            "Failed to serialize drawing style.",
                        )));
                    }
                };

                tx.execute(
                    "UPDATE drawings
                     SET points = ?1, style = ?2, updated_at = ?3
                     WHERE id = ?4",
                    params![next_points_json, next_style_json, updated_at, row_id],
                )
                .map_err(|_| PersistenceError::QueryFailed)?;

                Ok(Ok(updated))
            })
            .await?
    }

    /// Deletes a Drawing by ID. Per the IPC contract, missing Drawing deletion succeeds
    /// idempotently (`Ok(())` -> `null`).
    pub async fn delete_drawing(&self, raw_id: &str) -> Result<(), IpcError> {
        let id = validate_drawing_id(raw_id)?.to_string();

        self.db
            .transaction(move |tx| {
                tx.execute("DELETE FROM drawings WHERE id = ?1", params![id])
                    .map_err(|_| PersistenceError::QueryFailed)?;
                Ok(())
            })
            .await?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tempfile::tempdir;

    use super::*;
    use crate::drawings::model::{
        DrawingPoint, FibonacciRetracementStyle, RayLineStyle, RayStyle, RectangleStyle,
    };

    #[tokio::test]
    async fn persists_all_three_drawing_types_across_database_reopen_with_instrument_isolation() {
        let dir = tempdir().unwrap();

        let (rect_id, ray_id, fib_id, eth_id) = {
            let db = DatabaseWorker::open(dir.path()).unwrap();
            let service = DrawingService::new(db);

            let rect = service
                .create_drawing(json!({
                    "instrument": "kraken:btc-usd",
                    "type": "rectangle",
                    "points": [
                        { "time": 1704067200, "price": 42000.0 },
                        { "time": 1704240000, "price": 44500.0 }
                    ],
                    "style": { "borderColor": "#EF5350", "fillOpacity": 0.35 }
                }))
                .await
                .unwrap();

            let ray = service
                .create_drawing(json!({
                    "instrument": "KRAKEN:BTC/USD",
                    "type": "ray",
                    "points": [
                        { "time": 1704067200, "price": 41000.0 },
                        { "time": 1704153600, "price": 45000.0 }
                    ],
                    "style": { "color": "#00BCD4", "lineStyle": "dotted", "lineWidth": 2 }
                }))
                .await
                .unwrap();

            let fib = service
                .create_drawing(json!({
                    "instrument": "KRAKEN:BTC/USD",
                    "type": "fibonacci_retracement",
                    "points": [
                        { "time": 1704067200, "price": 40000.0 },
                        { "time": 1704326400, "price": 48000.0 }
                    ],
                    "style": {
                        "backgroundOpacity": 0.25,
                        "levels": [
                            { "ratio": 0.0, "enabled": true, "color": "#787B86" },
                            { "ratio": 0.618, "enabled": true, "color": "#4CAF50" },
                            { "ratio": -0.272, "enabled": true, "color": "#AABBCC" }
                        ]
                    }
                }))
                .await
                .unwrap();

            let eth = service
                .create_drawing(json!({
                    "instrument": "KRAKEN:ETH/USD",
                    "type": "rectangle",
                    "points": [
                        { "time": 1704067200, "price": 2200.0 },
                        { "time": 1704240000, "price": 2400.0 }
                    ]
                }))
                .await
                .unwrap();

            (
                rect.id().to_string(),
                ray.id().to_string(),
                fib.id().to_string(),
                eth.id().to_string(),
            )
        };

        // Reopen database from disk (simulates desktop app restart)
        let reopened_db = DatabaseWorker::open(dir.path()).unwrap();
        let reopened = DrawingService::new(reopened_db);

        let btc_list = reopened.list_drawings("KRAKEN:BTC-USD").await.unwrap();
        assert_eq!(btc_list.instrument, "KRAKEN:BTC/USD");
        assert_eq!(btc_list.drawings.len(), 3);

        let btc_ids: Vec<&str> = btc_list.drawings.iter().map(Drawing::id).collect();
        assert!(btc_ids.contains(&rect_id.as_str()));
        assert!(btc_ids.contains(&ray_id.as_str()));
        assert!(btc_ids.contains(&fib_id.as_str()));
        assert!(!btc_ids.contains(&eth_id.as_str()));

        // Verify hydrated styles and defaults
        let rect = btc_list
            .drawings
            .iter()
            .find(|d| d.id() == rect_id)
            .unwrap();
        assert_eq!(
            rect,
            &Drawing::Rectangle {
                id: rect_id.clone(),
                instrument: "KRAKEN:BTC/USD".to_string(),
                points: [
                    DrawingPoint {
                        time: 1704067200,
                        price: 42000.0
                    },
                    DrawingPoint {
                        time: 1704240000,
                        price: 44500.0
                    }
                ],
                style: RectangleStyle {
                    border_color: "#ef5350".to_string(),
                    fill_opacity: 0.35,
                    ..RectangleStyle::default()
                },
                created_at: rect.created_at(),
                updated_at: rect.updated_at(),
            }
        );

        let ray = btc_list.drawings.iter().find(|d| d.id() == ray_id).unwrap();
        match ray {
            Drawing::Ray { style, .. } => {
                assert_eq!(
                    style,
                    &RayStyle {
                        color: "#00bcd4".to_string(),
                        opacity: 1.0,
                        line_width: 2,
                        line_style: RayLineStyle::Dotted,
                    }
                );
            }
            _ => panic!("expected ray"),
        }

        let fib = btc_list.drawings.iter().find(|d| d.id() == fib_id).unwrap();
        match fib {
            Drawing::FibonacciRetracement { style, .. } => {
                assert_eq!(style.background_opacity, 0.25);
                assert_eq!(style.levels.len(), 3);
                assert_eq!(style.levels[2].ratio, -0.272);
                assert_eq!(style.levels[2].color, "#aabbcc");
                assert_eq!(
                    style.line_width,
                    FibonacciRetracementStyle::default().line_width
                );
            }
            _ => panic!("expected fibonacci_retracement"),
        }

        // ETH/USD isolated
        let eth_list = reopened.list_drawings("KRAKEN:ETH/USD").await.unwrap();
        assert_eq!(eth_list.drawings.len(), 1);
        assert_eq!(eth_list.drawings[0].id(), eth_id);
    }

    #[tokio::test]
    async fn updates_partially_reports_not_found_and_deletes_idempotently() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingService::new(db);

        let created = service
            .create_drawing(json!({
                "instrument": "KRAKEN:BTC/USD",
                "type": "ray",
                "points": [
                    { "time": 1704067200, "price": 100.0 },
                    { "time": 1704153600, "price": 400.0 }
                ]
            }))
            .await
            .unwrap();

        let updated = service
            .update_drawing(
                created.id(),
                json!({
                    "points": [
                        { "time": 1704153600, "price": 400.0 },
                        { "time": 1704067200, "price": 100.0 }
                    ],
                    "style": { "opacity": 0.5, "lineStyle": "dashed" }
                }),
            )
            .await
            .unwrap();

        assert_eq!(updated.id(), created.id());
        assert_eq!(updated.created_at(), created.created_at());
        assert!(updated.updated_at() >= created.updated_at());
        assert_eq!(
            updated.points(),
            &[
                DrawingPoint {
                    time: 1704153600,
                    price: 400.0
                },
                DrawingPoint {
                    time: 1704067200,
                    price: 100.0
                }
            ]
        );

        // Missing drawing update returns not_found
        let missing_update = service
            .update_drawing("does-not-exist", json!({ "style": { "opacity": 0.5 } }))
            .await
            .unwrap_err();
        assert_eq!(missing_update.code, IpcErrorCode::NotFound);

        // Invalid update leaves persisted row unchanged
        let bad_update = service
            .update_drawing(created.id(), json!({ "style": { "lineWidth": 9 } }))
            .await
            .unwrap_err();
        assert_eq!(bad_update.code, IpcErrorCode::InvalidInput);
        let listed = service.list_drawings("KRAKEN:BTC/USD").await.unwrap();
        assert_eq!(listed.drawings, vec![updated]);

        // Delete existing drawing succeeds
        service.delete_drawing(created.id()).await.unwrap();
        assert!(
            service
                .list_drawings("KRAKEN:BTC/USD")
                .await
                .unwrap()
                .drawings
                .is_empty()
        );

        // Missing drawing deletion succeeds idempotently per IPC contract
        service.delete_drawing(created.id()).await.unwrap();
        service.delete_drawing("never-existed").await.unwrap();
    }

    #[tokio::test]
    async fn rejects_empty_or_invalid_identifiers_with_invalid_input() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = DrawingService::new(db);

        assert_eq!(
            service.list_drawings("").await.unwrap_err().code,
            IpcErrorCode::InvalidInput
        );
        assert_eq!(
            service.list_drawings("BTC/USD").await.unwrap_err().code,
            IpcErrorCode::InvalidInput
        );
        assert_eq!(
            service
                .update_drawing("   ", json!({ "style": {} }))
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::InvalidInput
        );
        assert_eq!(
            service.delete_drawing("").await.unwrap_err().code,
            IpcErrorCode::InvalidInput
        );
    }

    #[tokio::test]
    async fn maps_sqlite_query_errors_to_sanitized_storage_failure() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();

        // Drop drawings table to simulate storage failure
        db.execute(|conn| {
            conn.execute("DROP TABLE drawings", [])
                .map_err(|_| PersistenceError::QueryFailed)?;
            Ok(())
        })
        .await
        .unwrap();

        let service = DrawingService::new(db);
        let err = service.list_drawings("KRAKEN:BTC/USD").await.unwrap_err();
        assert_eq!(err.code, IpcErrorCode::StorageFailure);
        assert!(!err.message.to_lowercase().contains("select"));
        assert!(!err.message.to_lowercase().contains("sqlite"));
    }
}
