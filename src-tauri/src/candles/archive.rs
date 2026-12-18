use super::CandleService;
use crate::market::{
    Candle, CandlesResponse, Timeframe, get_utc_month_start_seconds, get_utc_week_start_seconds,
    now_millis, parse_instrument_id, rollup_daily_candles_to_monthly,
    rollup_daily_candles_to_weekly,
};
use crate::persistence::{DatabaseWorker, PersistenceError};
use crate::providers::kraken_archive::{ArchiveIndex, ArchiveReader, DISCOVERY_URL, parse_daily};
use rusqlite::{OptionalExtension, params};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tokio::sync::watch;

type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
pub struct ArchiveJobs {
    jobs: Mutex<HashMap<String, (String, watch::Sender<bool>)>>,
    cancelled: Mutex<HashSet<String>>,
    flight: tokio::sync::Mutex<()>,
}
impl ArchiveJobs {
    pub fn cancel(&self, owner: &str, id: Option<&str>) {
        if let Some(id) = id {
            let mut cancelled = self.cancelled.lock().unwrap();
            if cancelled.len() >= 256 {
                cancelled.clear();
            }
            cancelled.insert(format!("{owner}:{id}"));
        }
        let mut jobs = self.jobs.lock().unwrap();
        if jobs
            .get(owner)
            .is_some_and(|(active, _)| id.is_none_or(|id| id == active))
            && let Some((_, sender)) = jobs.remove(owner)
        {
            let _ = sender.send(true);
        }
    }
    pub fn cancel_all(&self) {
        for (_, (_, sender)) in self.jobs.lock().unwrap().drain() {
            let _ = sender.send(true);
        }
    }
}
impl CandleService {
    pub fn cancel_archive(&self, owner: &str, id: Option<&str>) {
        self.archive.cancel(owner, id);
    }
    pub fn cancel_all_archives(&self) {
        self.archive.cancel_all();
    }
    pub async fn backfill_archive(
        &self,
        owner: &str,
        id: &str,
        instrument: &str,
        timeframe: &str,
    ) -> Result<CandlesResponse> {
        let parsed = parse_instrument_id(instrument).ok_or("Invalid archive Instrument")?;
        let tf = Timeframe::parse(timeframe).ok_or("Invalid archive Timeframe")?;
        if parsed.exchange != "KRAKEN"
            || !matches!(tf, Timeframe::D1 | Timeframe::W1 | Timeframe::M1)
            || id.len() > 128
        {
            return Err("Ineligible archive job".into());
        }
        if self
            .archive
            .cancelled
            .lock()
            .unwrap()
            .remove(&format!("{owner}:{id}"))
        {
            return Err("Cancelled archive job".into());
        }
        self.archive.cancel(owner, None);
        let (sender, mut cancelled) = watch::channel(false);
        self.archive
            .jobs
            .lock()
            .unwrap()
            .insert(owner.into(), (id.into(), sender));
        let task = async {
            let _flight = self.archive.flight.lock().await;
            let retry_key = format!("retry:{}", parsed.id);
            if let Some((saved, _)) = read_state(&self.db, &retry_key).await?
                && now_millis() - saved < 300_000
            {
                return Err("Archive retry cooldown".into());
            }
            for attempt in 0..3 {
                match self.import_archives(&parsed.id, &parsed.symbol).await {
                    Ok(()) => break,
                    Err(error) => {
                        eprintln!("Kraken archive attempt failed: {error}");
                        if attempt == 2 {
                            write_state(&self.db, &retry_key, error.clone()).await?;
                            return Err(error);
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(if attempt == 0 {
                            5
                        } else {
                            20
                        }))
                        .await;
                    }
                }
            }
            let daily = self
                .load_candles(&parsed.id, "1D")
                .await
                .map_err(|e| e.message)?;
            let coverage = coverage(&self.db, &parsed.id).await?;
            let candles = aggregate(&daily.candles, &coverage, tf);
            Ok(CandlesResponse {
                instrument: parsed.id.clone(),
                timeframe: tf,
                candles,
                stale: false,
                error: None,
            })
        };
        let result = tokio::select! { biased;
            _ = cancelled.changed() => Err("Cancelled archive job".into()),
            result = tokio::time::timeout(std::time::Duration::from_secs(180), task) => result.map_err(|_| "Archive job deadline".to_string()).and_then(|v| v)
        };
        let mut jobs = self.archive.jobs.lock().unwrap();
        if jobs.get(owner).is_some_and(|(active, _)| active == id) {
            jobs.remove(owner);
        }
        result
    }
    async fn import_archives(&self, instrument: &str, symbol: &str) -> Result<()> {
        let mut reader = ArchiveReader::default();
        let now = now_millis();
        let releases: Vec<Vec<String>> = match read_state(&self.db, "discovery").await? {
            Some((saved, value)) if now - saved < 86_400_000 => {
                serde_json::from_str(&value).map_err(|e| e.to_string())?
            }
            _ => {
                let releases = reader.discover(DISCOVERY_URL).await?;
                write_state(
                    &self.db,
                    "discovery",
                    serde_json::to_string(&releases).map_err(|e| e.to_string())?,
                )
                .await?;
                releases
            }
        };
        // Metadata confirms the requested Pair; aliases only change BTC to Kraken's XBT spelling.
        let pairs = self
            .kraken
            .fetch_asset_pairs()
            .await
            .map_err(|e| e.message)?;
        if !pairs.iter().any(|pair| pair.id == instrument) {
            return Err("Unknown archive Pair".into());
        }
        let mut names = vec![format!("{}_1440.csv", symbol.replace('/', ""))];
        if symbol.split('/').any(|asset| asset == "BTC") {
            names.push(format!(
                "{}_1440.csv",
                symbol
                    .split('/')
                    .map(|asset| if asset == "BTC" { "XBT" } else { asset })
                    .collect::<String>()
            ));
        }
        for urls in releases {
            let key = format!("index:{}", urls.join("|"));
            let cached: Option<ArchiveIndex> = read_state(&self.db, &key)
                .await?
                .and_then(|(_, value)| serde_json::from_str(&value).ok());
            let index = reader.index(urls, cached).await?;
            write_state(
                &self.db,
                &key,
                serde_json::to_string(&index).map_err(|e| e.to_string())?,
            )
            .await?;
            let identity = index.identity();
            let existing = coverage(&self.db, instrument).await?;
            if existing.iter().any(|(source, _, _)| source == &identity) {
                continue;
            }
            let manifest = reader.member(&index, &["MANIFEST.json".into()]).await?;
            let (start, end) = manifest_coverage(&manifest)?;
            if existing.iter().any(|(_, a, b)| *a <= start && *b >= end) {
                continue;
            }
            let bytes = reader.member(&index, &names).await?;
            let candles = parse_daily(&bytes, now.div_euclid(1000))?;
            if candles
                .iter()
                .any(|c| c.open_time < start || c.open_time >= end)
            {
                return Err("Member outside manifest coverage".into());
            }
            let instrument = instrument.to_string();
            self.db.transaction(move |tx| {
                for c in candles {
                    tx.execute("INSERT OR IGNORE INTO candles (instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES (?1,'1D',?2,?3,?4,?5,?6,?7,1)", params![instrument,c.open_time,c.open,c.high,c.low,c.close,c.volume]).map_err(|_| PersistenceError::QueryFailed)?;
                }
                tx.execute("INSERT INTO archive_coverage (instrument,source,start,end) VALUES (?1,?2,?3,?4)", params![instrument,identity,start,end]).map_err(|_| PersistenceError::QueryFailed)?;
                Ok(())
            }).await.map_err(|e| format!("{e:?}"))?;
        }
        Ok(())
    }
}
async fn read_state(db: &DatabaseWorker, key: &str) -> Result<Option<(i64, String)>> {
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
async fn write_state(db: &DatabaseWorker, key: &str, value: String) -> Result<()> {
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
pub(super) async fn coverage(
    db: &DatabaseWorker,
    instrument: &str,
) -> Result<Vec<(String, i64, i64)>> {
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
fn manifest_coverage(bytes: &[u8]) -> Result<(i64, i64)> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if value["product"] != "ohlcvt" || value["schema_version"] != 1 || value["has_header"] != false
    {
        return Err("Unsupported manifest".into());
    }
    let date = |key: &str| -> Result<i64> {
        let text = value["coverage"][key]
            .as_str()
            .ok_or("Missing coverage date")?;
        let parts = text
            .split('-')
            .map(str::parse::<i64>)
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if parts.len() != 3
            || !(1..=12).contains(&parts[1])
            || !(1..=31).contains(&parts[2])
            || !(2000..=2100).contains(&parts[0])
        {
            return Err("Invalid coverage date".into());
        }
        let days = crate::market::days_from_civil(parts[0], parts[1] as u32, parts[2] as u32);
        if crate::market::civil_from_days(days) != (parts[0], parts[1] as u32, parts[2] as u32) {
            return Err("Invalid coverage date".into());
        }
        Ok(days * 86400)
    };
    let start = date("start")?;
    let end = date("end")? + 86400;
    if end <= start {
        return Err("Invalid coverage order".into());
    }
    Ok((start, end))
}
pub(super) fn aggregate(
    daily: &[Candle],
    coverage: &[(String, i64, i64)],
    tf: Timeframe,
) -> Vec<Candle> {
    if tf == Timeframe::D1 {
        return daily.to_vec();
    }
    let buckets = if tf == Timeframe::W1 {
        rollup_daily_candles_to_weekly(daily, now_millis() / 1000)
    } else {
        rollup_daily_candles_to_monthly(daily)
    };
    if coverage.is_empty() {
        return buckets;
    }
    // Include REST coverage only for a contiguous sequence; archive omissions are covered by manifests.
    let mut ranges: Vec<_> = coverage.iter().map(|(_, a, b)| (*a, *b)).collect();
    for c in daily {
        ranges.push((c.open_time, c.open_time + 86400));
    }
    ranges.sort_unstable();
    let mut merged: Vec<(i64, i64)> = Vec::new();
    for (a, b) in ranges {
        if let Some(last) = merged.last_mut()
            && a <= last.1
        {
            last.1 = last.1.max(b);
            continue;
        }
        merged.push((a, b));
    }
    buckets
        .into_iter()
        .filter(|c| {
            if !c.is_closed {
                return true;
            }
            let end = if tf == Timeframe::W1 {
                get_utc_week_start_seconds(c.open_time) + 604800
            } else {
                get_utc_month_start_seconds(c.open_time + 32 * 86400)
            };
            merged.iter().any(|(a, b)| *a <= c.open_time && *b >= end)
        })
        .collect()
}
