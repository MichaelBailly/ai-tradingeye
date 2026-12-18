use super::{DatabaseWorker, PersistenceError};
use crate::market::{Candle, now_millis};
use rusqlite::{OptionalExtension, params};
type Result<T> = std::result::Result<T, String>;
pub async fn read_state(db: &DatabaseWorker, key: &str) -> Result<Option<(i64, String)>> {
    let key = key.to_string();
    db.execute(move |conn| {
        conn.query_row(
            "SELECT updated_at,value FROM archive_state WHERE key=?1",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| PersistenceError::QueryFailed)
    })
    .await
    .map_err(|e| format!("{e:?}"))
}
pub async fn write_state(db: &DatabaseWorker, key: &str, value: String) -> Result<()> {
    let key = key.to_string();
    db.execute(move |conn| {
        conn.execute(
            "INSERT OR REPLACE INTO archive_state (key,updated_at,value) VALUES (?1,?2,?3)",
            params![key, now_millis(), value],
        )
        .map_err(|_| PersistenceError::QueryFailed)?;
        Ok(())
    })
    .await
    .map_err(|e| format!("{e:?}"))
}
pub async fn coverage(db: &DatabaseWorker, instrument: &str) -> Result<Vec<(String, i64, i64)>> {
    let instrument = instrument.to_string();
    db.execute(move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT source,start,end FROM archive_coverage WHERE instrument=?1 ORDER BY start",
            )
            .map_err(|_| PersistenceError::QueryFailed)?;
        stmt.query_map([instrument], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|_| PersistenceError::QueryFailed)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| PersistenceError::QueryFailed)
    })
    .await
    .map_err(|e| format!("{e:?}"))
}

#[allow(clippy::too_many_arguments)]
pub async fn commit_import(
    db: &DatabaseWorker,
    instrument: String,
    identity: String,
    start: i64,
    end: i64,
    candles: Vec<Candle>,
    cancelled: tokio::sync::watch::Receiver<bool>,
    active: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<()> {
    db.transaction(move |tx| {
 let allowed = || !*cancelled.borrow() && active.load(std::sync::atomic::Ordering::Acquire);
 if !allowed() { return Err(PersistenceError::QueryFailed); }
                for c in candles {
                    tx.execute("INSERT OR IGNORE INTO candles (instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES (?1,'1D',?2,?3,?4,?5,?6,?7,1)", params![instrument,c.open_time,c.open,c.high,c.low,c.close,c.volume]).map_err(|_| PersistenceError::QueryFailed)?;
                }
                tx.execute("INSERT INTO archive_coverage (instrument,source,start,end) VALUES (?1,?2,?3,?4)", params![instrument,identity,start,end]).map_err(|_| PersistenceError::QueryFailed)?;
                if !allowed() { return Err(PersistenceError::QueryFailed); }
                Ok(())
            }).await.map_err(|e| format!("{e:?}"))
}
