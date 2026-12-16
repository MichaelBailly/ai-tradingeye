use std::collections::BTreeMap;

use crate::live::{LiveOhlcUpdate, LiveVolumeMode};
use crate::market::{Timeframe, get_utc_month_start_seconds};
use crate::providers::alpaca::is_us_eastern_dst;

use super::ws_protocol::{AlpacaWsBar, AlpacaWsBarKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AlpacaSubscriptionFeed {
    Intraday,
    Daily,
}

impl AlpacaSubscriptionFeed {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Intraday => "intraday",
            Self::Daily => "daily",
        }
    }
}

pub const fn alpaca_feed_for_timeframe(timeframe: Timeframe) -> AlpacaSubscriptionFeed {
    match timeframe {
        Timeframe::H1 | Timeframe::H4 => AlpacaSubscriptionFeed::Intraday,
        Timeframe::D1 | Timeframe::W1 | Timeframe::M1 => AlpacaSubscriptionFeed::Daily,
    }
}

/// Returns Alpaca's `1Week` bar open boundary: Monday `00:00:00 America/New_York`
/// (`05:00:00Z` during EST, `04:00:00Z` during EDT) in Unix seconds.
pub fn get_alpaca_week_start_seconds(open_time_seconds: i64) -> i64 {
    let offset_seconds = if is_us_eastern_dst(open_time_seconds) {
        -4 * 3_600
    } else {
        -5 * 3_600
    };
    let local_seconds = open_time_seconds + offset_seconds;
    let local_days = local_seconds.div_euclid(86_400);
    // 1970-01-01 was Thursday (4 where 0 = Sun, 1 = Mon, ..., 6 = Sat).
    let local_dow = (local_days + 4).rem_euclid(7);
    let days_since_monday = (local_dow + 6).rem_euclid(7);
    let monday_days = local_days - days_since_monday;
    // US DST transitions happen on Sundays at 02:00 local, so Monday noon UTC always
    // reflects Monday's exact EST/EDT offset.
    let monday_noon_utc = monday_days * 86_400 + 12 * 3_600;
    let monday_utc_offset_hours = if is_us_eastern_dst(monday_noon_utc) {
        4
    } else {
        5
    };
    monday_days * 86_400 + monday_utc_offset_hours * 3_600
}

fn bucket_open_time(open_time_seconds: i64, timeframe: Timeframe) -> i64 {
    match timeframe {
        Timeframe::H1 => open_time_seconds.div_euclid(3_600) * 3_600,
        Timeframe::H4 => open_time_seconds.div_euclid(14_400) * 14_400,
        Timeframe::D1 => open_time_seconds,
        Timeframe::W1 => get_alpaca_week_start_seconds(open_time_seconds),
        Timeframe::M1 => get_utc_month_start_seconds(open_time_seconds),
    }
}

#[derive(Debug, Clone)]
pub struct AlpacaBarAggregator {
    instrument: String,
    timeframe: Timeframe,
    expected_feed: AlpacaSubscriptionFeed,
    current_bucket: Option<i64>,
    seeded_from_rollover: bool,
    entries_by_time: BTreeMap<i64, AlpacaWsBar>,
}

impl AlpacaBarAggregator {
    pub fn new(instrument: impl Into<String>, timeframe: Timeframe) -> Self {
        Self {
            instrument: instrument.into(),
            timeframe,
            expected_feed: alpaca_feed_for_timeframe(timeframe),
            current_bucket: None,
            seeded_from_rollover: false,
            entries_by_time: BTreeMap::new(),
        }
    }

    pub fn apply(&mut self, bar: &AlpacaWsBar) -> Option<LiveOhlcUpdate> {
        let bar_feed = match bar.kind {
            AlpacaWsBarKind::DailyBar => AlpacaSubscriptionFeed::Daily,
            AlpacaWsBarKind::Bar | AlpacaWsBarKind::UpdatedBar => AlpacaSubscriptionFeed::Intraday,
        };
        if bar_feed != self.expected_feed {
            return None;
        }

        let bucket = bucket_open_time(bar.open_time, self.timeframe);
        match self.current_bucket {
            Some(current) if bucket < current => return None,
            None => {
                self.current_bucket = Some(bucket);
                self.seeded_from_rollover = false;
                self.entries_by_time.clear();
            }
            Some(current) if bucket > current => {
                self.current_bucket = Some(bucket);
                self.seeded_from_rollover = true;
                self.entries_by_time.clear();
            }
            Some(_) => {}
        }

        self.entries_by_time.insert(bar.open_time, bar.clone());

        let first = self.entries_by_time.values().next()?;
        let last = self.entries_by_time.values().next_back()?;
        let mut high = first.high;
        let mut low = first.low;
        let mut volume = 0.0;

        for entry in self.entries_by_time.values() {
            if entry.high > high {
                high = entry.high;
            }
            if entry.low < low {
                low = entry.low;
            }
            volume += entry.volume;
        }

        let partial_volume = if self.timeframe != Timeframe::D1 && !self.seeded_from_rollover {
            Some(true)
        } else {
            None
        };

        Some(LiveOhlcUpdate {
            instrument: self.instrument.clone(),
            timeframe: self.timeframe,
            volume_mode: LiveVolumeMode::Total,
            open_time: bucket,
            open: first.open,
            high,
            low,
            close: last.close,
            volume,
            partial_volume,
        })
    }

    pub fn reset(&mut self) {
        self.current_bucket = None;
        self.seeded_from_rollover = false;
        self.entries_by_time.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::alpaca::parse_rfc3339_to_unix_seconds;

    #[allow(clippy::too_many_arguments)]
    fn make_bar(
        kind: AlpacaWsBarKind,
        iso: &str,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
    ) -> AlpacaWsBar {
        AlpacaWsBar {
            kind,
            symbol: "AAPL".to_string(),
            open_time: parse_rfc3339_to_unix_seconds(iso).expect("valid iso"),
            open,
            high,
            low,
            close,
            volume,
        }
    }

    #[test]
    fn aggregates_minute_and_updated_bars_into_1h_forming_candles_with_replacement_and_rollover() {
        let mut agg = AlpacaBarAggregator::new("NASDAQ:AAPL", Timeframe::H1);

        // Ignores dailyBars on 1H
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::DailyBar,
                "2025-01-21T05:00:00Z",
                190.0,
                195.0,
                189.0,
                194.0,
                50_000.0,
            )),
            None
        );

        let bucket_15 = parse_rfc3339_to_unix_seconds("2025-01-21T15:00:00Z").unwrap();
        let bucket_16 = parse_rfc3339_to_unix_seconds("2025-01-21T16:00:00Z").unwrap();

        // 15:00Z minute bar -> unseeded initial bucket has partialVolume: true
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T15:00:00Z",
                190.0,
                191.0,
                189.5,
                190.5,
                1000.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H1,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_15,
                open: 190.0,
                high: 191.0,
                low: 189.5,
                close: 190.5,
                volume: 1000.0,
                partial_volume: Some(true),
            })
        );

        // 15:01Z minute bar accumulates volume and updates high/close
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T15:01:00Z",
                190.5,
                192.0,
                190.0,
                191.5,
                1500.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H1,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_15,
                open: 190.0,
                high: 192.0,
                low: 189.5,
                close: 191.5,
                volume: 2500.0,
                partial_volume: Some(true),
            })
        );

        // updatedBar revises 15:00Z without double-counting volume and preserves 15:01Z close
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::UpdatedBar,
                "2025-01-21T15:00:00Z",
                189.8,
                191.2,
                189.0,
                190.6,
                1200.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H1,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_15,
                open: 189.8,
                high: 192.0,
                low: 189.0,
                close: 191.5,
                volume: 2700.0,
                partial_volume: Some(true),
            })
        );

        // Rollover into 16:00Z bucket -> full bucket observed from start, so partialVolume is None
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T16:00:00Z",
                191.5,
                193.0,
                191.2,
                192.5,
                800.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H1,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_16,
                open: 191.5,
                high: 193.0,
                low: 191.2,
                close: 192.5,
                volume: 800.0,
                partial_volume: None,
            })
        );

        // Stale bar from previous 15:00Z bucket is ignored
        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::UpdatedBar,
                "2025-01-21T15:59:00Z",
                191.0,
                192.0,
                190.0,
                191.5,
                900.0,
            )),
            None
        );

        // Reset allows fresh unseeded bucket aggregation
        agg.reset();
        let after_reset = agg
            .apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T15:30:00Z",
                190.0,
                190.5,
                189.9,
                190.2,
                400.0,
            ))
            .expect("accepts bar after reset");
        assert_eq!(after_reset.open_time, bucket_15);
        assert_eq!(after_reset.partial_volume, Some(true));
    }

    #[test]
    fn aggregates_minute_bars_into_4h_utc_buckets_and_rolls_over_at_4h_boundary() {
        let mut agg = AlpacaBarAggregator::new("NASDAQ:AAPL", Timeframe::H4);
        let bucket_12 = parse_rfc3339_to_unix_seconds("2025-01-21T12:00:00Z").unwrap();
        let bucket_16 = parse_rfc3339_to_unix_seconds("2025-01-21T16:00:00Z").unwrap();

        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T14:30:00Z",
                100.0,
                102.0,
                99.0,
                101.0,
                500.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H4,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_12,
                open: 100.0,
                high: 102.0,
                low: 99.0,
                close: 101.0,
                volume: 500.0,
                partial_volume: Some(true),
            })
        );

        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T15:45:00Z",
                101.0,
                104.0,
                100.5,
                103.5,
                700.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H4,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_12,
                open: 100.0,
                high: 104.0,
                low: 99.0,
                close: 103.5,
                volume: 1200.0,
                partial_volume: Some(true),
            })
        );

        assert_eq!(
            agg.apply(&make_bar(
                AlpacaWsBarKind::Bar,
                "2025-01-21T16:00:00Z",
                103.5,
                105.0,
                103.0,
                104.2,
                300.0,
            )),
            Some(LiveOhlcUpdate {
                instrument: "NASDAQ:AAPL".to_string(),
                timeframe: Timeframe::H4,
                volume_mode: LiveVolumeMode::Total,
                open_time: bucket_16,
                open: 103.5,
                high: 105.0,
                low: 103.0,
                close: 104.2,
                volume: 300.0,
                partial_volume: None,
            })
        );
    }

    #[test]
    fn computes_alpaca_monday_ny_midnight_week_starts_across_est_and_edt() {
        let ts = |iso: &str| parse_rfc3339_to_unix_seconds(iso).unwrap();

        // 2025-01-20 is Monday (EST -> 05:00:00Z)
        let jan_mon = ts("2025-01-20T05:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-01-20T05:00:00Z")),
            jan_mon
        );
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-01-22T05:00:00Z")),
            jan_mon
        );
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-01-26T23:59:00Z")),
            jan_mon
        );
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-01-27T04:59:00Z")),
            jan_mon
        );

        // Next Monday 2025-01-27 (EST -> 05:00:00Z)
        let next_jan_mon = ts("2025-01-27T05:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-01-27T05:00:00Z")),
            next_jan_mon
        );

        // Summer week: 2025-07-07 is Monday (EDT -> 04:00:00Z)
        let jul_mon = ts("2025-07-07T04:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-07-07T04:00:00Z")),
            jul_mon
        );
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-07-09T04:00:00Z")),
            jul_mon
        );

        // Monday right after spring-forward DST (2025-03-10 -> EDT 04:00:00Z)
        let post_dst_mon = ts("2025-03-10T04:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-03-11T04:00:00Z")),
            post_dst_mon
        );

        // Sunday after spring-forward DST (2025-03-09 -> still belongs to EST Monday 2025-03-03 05:00Z)
        let pre_dst_mon = ts("2025-03-03T05:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-03-09T12:00:00Z")),
            pre_dst_mon
        );

        // Fall-back DST: Monday 2025-11-03 is EST 05:00Z, Sunday 2025-11-02 belongs to EDT Monday 2025-10-27 04:00Z
        let pre_fallback_mon = ts("2025-10-27T04:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-11-02T12:00:00Z")),
            pre_fallback_mon
        );
        let post_fallback_mon = ts("2025-11-03T05:00:00Z");
        assert_eq!(
            get_alpaca_week_start_seconds(ts("2025-11-03T05:00:00Z")),
            post_fallback_mon
        );
    }

    #[test]
    fn aggregates_daily_bars_into_1d_1w_and_1m_with_replacement_downward_correction_and_rollover() {
        let ts = |iso: &str| parse_rfc3339_to_unix_seconds(iso).unwrap();
        let mut daily = AlpacaBarAggregator::new("ARCA:SPY", Timeframe::D1);
        let mut weekly = AlpacaBarAggregator::new("ARCA:SPY", Timeframe::W1);
        let mut monthly = AlpacaBarAggregator::new("ARCA:SPY", Timeframe::M1);

        // Ignores intraday minute bars on 1D/1W/1M
        let minute_bar = make_bar(
            AlpacaWsBarKind::Bar,
            "2025-01-21T15:00:00Z",
            500.0,
            501.0,
            499.0,
            500.5,
            100.0,
        );
        assert_eq!(daily.apply(&minute_bar), None);
        assert_eq!(weekly.apply(&minute_bar), None);
        assert_eq!(monthly.apply(&minute_bar), None);

        let tue1 = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-01-21T05:00:00Z",
            500.0,
            505.0,
            498.0,
            502.0,
            100_000.0,
        );
        let tue2 = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-01-21T05:00:00Z",
            500.0,
            508.0,
            498.0,
            507.0,
            250_000.0,
        );
        let wed = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-01-22T05:00:00Z",
            507.0,
            512.0,
            506.0,
            510.0,
            150_000.0,
        );
        let next_mon = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-01-27T05:00:00Z",
            510.0,
            515.0,
            509.0,
            514.0,
            120_000.0,
        );
        let feb = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-02-03T05:00:00Z",
            514.0,
            520.0,
            513.0,
            518.0,
            90_000.0,
        );
        let feb_corrected = make_bar(
            AlpacaWsBarKind::DailyBar,
            "2025-02-03T05:00:00Z",
            514.0,
            519.0,
            513.5,
            517.0,
            75_000.0,
        );

        // 1D: never sets partial_volume, replaces same-day snapshot without double-counting
        assert_eq!(
            daily.apply(&tue1),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::D1,
                volume_mode: LiveVolumeMode::Total,
                open_time: ts("2025-01-21T05:00:00Z"),
                open: 500.0,
                high: 505.0,
                low: 498.0,
                close: 502.0,
                volume: 100_000.0,
                partial_volume: None,
            })
        );
        assert_eq!(
            daily.apply(&tue2),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::D1,
                volume_mode: LiveVolumeMode::Total,
                open_time: ts("2025-01-21T05:00:00Z"),
                open: 500.0,
                high: 508.0,
                low: 498.0,
                close: 507.0,
                volume: 250_000.0,
                partial_volume: None,
            })
        );
        assert_eq!(
            daily.apply(&wed),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::D1,
                volume_mode: LiveVolumeMode::Total,
                open_time: ts("2025-01-22T05:00:00Z"),
                open: 507.0,
                high: 512.0,
                low: 506.0,
                close: 510.0,
                volume: 150_000.0,
                partial_volume: None,
            })
        );

        // 1W: anchored at Monday 00:00 America/New_York (EST 05:00:00Z)
        let jan20_week = ts("2025-01-20T05:00:00Z");
        let jan27_week = ts("2025-01-27T05:00:00Z");
        assert_eq!(weekly.apply(&tue1).unwrap().volume, 100_000.0);
        assert_eq!(weekly.apply(&tue2).unwrap().volume, 250_000.0);
        assert_eq!(
            weekly.apply(&wed),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::W1,
                volume_mode: LiveVolumeMode::Total,
                open_time: jan20_week,
                open: 500.0,
                high: 512.0,
                low: 498.0,
                close: 510.0,
                volume: 400_000.0,
                partial_volume: Some(true),
            })
        );
        assert_eq!(
            weekly.apply(&next_mon),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::W1,
                volume_mode: LiveVolumeMode::Total,
                open_time: jan27_week,
                open: 510.0,
                high: 515.0,
                low: 509.0,
                close: 514.0,
                volume: 120_000.0,
                partial_volume: None,
            })
        );

        // 1M: anchored at UTC month start, downward correction replaces day volume cleanly
        let jan1_month = ts("2025-01-01T00:00:00Z");
        let feb1_month = ts("2025-02-01T00:00:00Z");
        assert_eq!(monthly.apply(&tue1).unwrap().volume, 100_000.0);
        assert_eq!(monthly.apply(&tue2).unwrap().volume, 250_000.0);
        assert_eq!(monthly.apply(&wed).unwrap().volume, 400_000.0);
        assert_eq!(
            monthly.apply(&next_mon),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::M1,
                volume_mode: LiveVolumeMode::Total,
                open_time: jan1_month,
                open: 500.0,
                high: 515.0,
                low: 498.0,
                close: 514.0,
                volume: 520_000.0,
                partial_volume: Some(true),
            })
        );
        assert_eq!(
            monthly.apply(&feb),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::M1,
                volume_mode: LiveVolumeMode::Total,
                open_time: feb1_month,
                open: 514.0,
                high: 520.0,
                low: 513.0,
                close: 518.0,
                volume: 90_000.0,
                partial_volume: None,
            })
        );
        assert_eq!(
            monthly.apply(&feb_corrected),
            Some(LiveOhlcUpdate {
                instrument: "ARCA:SPY".to_string(),
                timeframe: Timeframe::M1,
                volume_mode: LiveVolumeMode::Total,
                open_time: feb1_month,
                open: 514.0,
                high: 519.0,
                low: 513.5,
                close: 517.0,
                volume: 75_000.0,
                partial_volume: None,
            })
        );
    }
}
