use super::CandleService;
use crate::market::{
    Candle, CandlesResponse, Timeframe, get_utc_week_start_seconds, now_millis,
    parse_instrument_id, rollup_daily_candles_to_monthly,
    rollup_daily_candles_to_weekly_with_coverage,
};
pub(super) use crate::persistence::archive::coverage;
use crate::persistence::archive::{commit_import, read_state, write_state};
use crate::providers::kraken_archive::manifest_coverage;
use crate::providers::kraken_archive::{ArchiveIndex, ArchiveReader, parse_daily};

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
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
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(id) = id {
            let mut cancelled = self.cancelled.lock().unwrap();
            if cancelled.len() >= 256 {
                cancelled.clear();
            }
            cancelled.insert(format!("{owner}:{id}"));
        }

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
        let mut cancelled = {
            let mut jobs = self.archive.jobs.lock().unwrap();
            if self
                .archive
                .cancelled
                .lock()
                .unwrap()
                .remove(&format!("{owner}:{id}"))
            {
                return Err("Cancelled archive job".into());
            }
            if let Some((_, sender)) = jobs.remove(owner) {
                let _ = sender.send(true);
            }
            let (sender, receiver) = watch::channel(false);
            jobs.insert(owner.into(), (id.into(), sender));
            receiver
        };
        let active = Arc::new(AtomicBool::new(true));
        let cancelled_import = cancelled.clone();
        let task = async {
            let _flight = self.archive.flight.lock().await;
            let retry_key = format!("retry:{}", parsed.id);
            if let Some((saved, _)) = read_state(&self.db, &retry_key).await?
                && (0..300_000).contains(&(now_millis() - saved))
            {
                return Err("Archive retry cooldown".into());
            }
            let mut failed = false;
            for attempt in 0..3 {
                match self
                    .import_archives(&parsed.id, cancelled_import.clone(), active.clone())
                    .await
                {
                    Ok(()) => break,
                    Err(error) => {
                        eprintln!("Kraken archive attempt failed: {error}");
                        if attempt == 2 {
                            write_state(&self.db, &retry_key, error.clone()).await?;
                            failed = true;
                            break;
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
            let candles = aggregate(&daily.candles, &coverage, tf, (self.now)() / 1000);
            Ok(CandlesResponse {
                instrument: parsed.id.clone(),
                timeframe: tf,
                candles,
                stale: failed,
                error: None,
            })
        };
        let result = tokio::select! { biased;
            _ = cancelled.changed() => Err("Cancelled archive job".into()),
            result = tokio::time::timeout(std::time::Duration::from_secs(180), task) => result.map_err(|_| "Archive job deadline".to_string()).and_then(|v| v)
        };
        active.store(false, Ordering::Release);
        let mut jobs = self.archive.jobs.lock().unwrap();
        if jobs.get(owner).is_some_and(|(active, _)| active == id) {
            jobs.remove(owner);
        }
        result
    }
    async fn import_archives(
        &self,
        instrument: &str,
        cancelled: watch::Receiver<bool>,
        active: Arc<AtomicBool>,
    ) -> Result<()> {
        let mut reader = ArchiveReader::default();
        let now = now_millis();
        let releases: Vec<Vec<String>> = match read_state(&self.db, "discovery").await? {
            Some((saved, value)) if (0..86_400_000).contains(&(now - saved)) => {
                serde_json::from_str(&value).map_err(|e| e.to_string())?
            }
            _ => {
                let releases = reader.discover(&self.archive_source_url).await?;
                write_state(
                    &self.db,
                    "discovery",
                    serde_json::to_string(&releases).map_err(|e| e.to_string())?,
                )
                .await?;
                releases
            }
        };
        let names = self
            .kraken
            .fetch_archive_member_names(instrument)
            .await
            .map_err(|e| e.message)?;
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
            if end > now / 1000 {
                return Err("Unclosed archive coverage".into());
            }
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
            commit_import(
                &self.db,
                instrument,
                identity,
                start,
                end,
                candles,
                cancelled.clone(),
                active.clone(),
            )
            .await?;
        }
        Ok(())
    }
}
pub(super) fn aggregate(
    daily: &[Candle],
    coverage: &[(String, i64, i64)],
    tf: Timeframe,
    now: i64,
) -> Vec<Candle> {
    if tf == Timeframe::D1 {
        return daily.to_vec();
    }
    let buckets = if tf == Timeframe::W1 {
        rollup_daily_candles_to_weekly_with_coverage(
            daily,
            now,
            coverage.iter().map(|(_, start, _)| *start).min(),
        )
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
                {
                    let (year, month, _) = crate::market::civil_from_days(c.open_time / 86400);
                    crate::market::days_from_civil(
                        year + i64::from(month == 12),
                        if month == 12 { 1 } else { month + 1 },
                        1,
                    ) * 86400
                }
            };
            merged.iter().any(|(a, b)| *a <= c.open_time && *b >= end)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::DatabaseWorker;
    use crate::providers::kraken::KrakenRestClient;
    use crate::providers::kraken_archive::tests::server;
    use std::sync::Arc;
    #[tokio::test]
    async fn imports_alias_history_preserves_rest_and_reuses_durable_completion() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = server("ok").await;
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = CandleService::with_options(
            db.clone(),
            Arc::new(KrakenRestClient::new(Some(url.clone()))),
            Arc::new(|| 1_706_745_600_000),
            30_000,
        )
        .with_archive_source(format!("{url}/discovery"));
        let initial = service.load_candles("KRAKEN:BTC/USD", "1D").await.unwrap();
        assert_eq!(initial.candles.len(), 2);
        let result = service
            .backfill_archive("test", "job1", "KRAKEN:BTC/USD", "1D")
            .await
            .unwrap();
        assert_eq!(result.candles.len(), 3);
        assert_eq!(result.candles[0].open, 10.);
        assert_eq!(result.candles[1].volume, 40.);
        assert_eq!(result.candles[2], initial.candles[1]);
        assert_eq!(coverage(&db, "KRAKEN:BTC/USD").await.unwrap().len(), 1);
        let weekly = service.load_candles("KRAKEN:BTC/USD", "1W").await.unwrap();
        assert_eq!(weekly.candles[0].open_time, 1_704_067_200);
        assert_eq!(weekly.candles[0].volume, 3.);
        let monthly = service.load_candles("KRAKEN:BTC/USD", "1M").await.unwrap();
        assert_eq!(monthly.candles[0].volume, 43.);
        assert_eq!(monthly.candles[0].close, 110.);
        assert!(monthly.candles[0].is_closed);
        assert!(!monthly.candles[1].is_closed);
        drop(service);
        drop(db);
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = CandleService::with_options(
            db.clone(),
            Arc::new(KrakenRestClient::new(Some(url.clone()))),
            Arc::new(|| 1_706_745_600_000),
            30_000,
        )
        .with_archive_source(format!("{url}/discovery"));
        let repeated = service
            .backfill_archive("test", "job2", "KRAKEN:BTC/USD", "1D")
            .await
            .unwrap();
        assert_eq!(repeated.candles, result.candles);
        assert_eq!(coverage(&db, "KRAKEN:BTC/USD").await.unwrap().len(), 1);
        server.abort();
    }
    #[tokio::test]
    async fn cancelling_the_owner_stops_a_pending_transfer_without_completion() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = server("slow").await;
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let service = CandleService::new(
            db.clone(),
            Arc::new(KrakenRestClient::new(Some(url.clone()))),
        )
        .with_archive_source(format!("{url}/discovery"));
        let job_service = service.clone();
        let task = tokio::spawn(async move {
            job_service
                .backfill_archive("test", "job", "KRAKEN:BTC/USD", "1D")
                .await
        });
        tokio::task::yield_now().await;
        service.cancel_archive("test", Some("job"));
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(1), task)
                .await
                .unwrap()
                .unwrap()
                .is_err()
        );
        assert!(coverage(&db, "KRAKEN:BTC/USD").await.unwrap().is_empty());
        server.abort();
    }
}
