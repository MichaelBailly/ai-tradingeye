use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;

use super::aggregator::AlpacaSubscriptionFeed;
use super::ws_protocol::{AlpacaWsControlMessage, SubscriptionSnapshot};

pub const ACKNOWLEDGEMENT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FeedAction {
    Subscribe,
    Unsubscribe,
}

impl FeedAction {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Subscribe => "subscribe",
            Self::Unsubscribe => "unsubscribe",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpacaFeedRequest {
    pub action: FeedAction,
    pub symbol: String,
    pub feed: AlpacaSubscriptionFeed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedMembershipStatus {
    Ready,
    Rejected,
    Waiting,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SubscriptionEffects {
    /// Outbound subscribe/unsubscribe request to transmit, paired with its monotonic deadline id.
    pub send: Option<(u64, AlpacaFeedRequest)>,
    /// Whether any active acknowledgement deadline timer should be cancelled.
    pub cancel_deadline: bool,
    /// Whether uncertain/contradictory state or timeout requires closing the socket and recovering.
    pub failed: bool,
    /// Whether confirmed subscription progress occurred (resets reconnect failure streak).
    pub progress: bool,
    /// Whether channel readiness/rejection statuses should be recomputed and published.
    pub changed: bool,
    /// Idle channel keys evicted early to stay within the symbol capacity limit.
    pub evicted_channels: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FeedState {
    Absent,
    Ready,
    Rejected,
}

#[derive(Debug, Clone)]
struct FeedEntry {
    symbol: String,
    feed: AlpacaSubscriptionFeed,
    members: BTreeMap<String, Option<i64>>,
    state: FeedState,
}

#[derive(Debug, Clone)]
struct PendingRequest {
    id: u64,
    action: FeedAction,
    symbol: String,
    feed: AlpacaSubscriptionFeed,
    feed_key: String,
    partially_applied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamKind {
    Bars,
    UpdatedBars,
    DailyBars,
}

const ALL_STREAMS: [StreamKind; 3] = [
    StreamKind::Bars,
    StreamKind::UpdatedBars,
    StreamKind::DailyBars,
];

fn feed_key(symbol: &str, feed: AlpacaSubscriptionFeed) -> String {
    format!("{symbol}|{}", feed.as_str())
}

fn is_attributable_subscription_error(code: i64, msg: &str) -> bool {
    if code == 405 || code == 409 {
        return true;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("symbol limit") || lower.contains("subscription limit")
}

/// Pure, single-owner state machine managing shared Alpaca Ticker/feed subscriptions,
/// serialized subscribe/unsubscribe operations, confirmed readiness, rejection isolation,
/// idle capacity eviction, and 10-second acknowledgement deadlines.
#[derive(Debug)]
pub struct AlpacaSubscriptionState {
    max_symbols: usize,
    feeds: HashMap<String, FeedEntry>,
    feed_order: Vec<String>,
    members: HashMap<String, String>,
    confirmed_bars: HashSet<String>,
    confirmed_updated_bars: HashSet<String>,
    confirmed_daily_bars: HashSet<String>,
    connected: bool,
    pending: Option<PendingRequest>,
    next_request_id: u64,
}

impl AlpacaSubscriptionState {
    pub fn new(max_symbols: usize) -> Self {
        Self {
            max_symbols,
            feeds: HashMap::new(),
            feed_order: Vec::new(),
            members: HashMap::new(),
            confirmed_bars: HashSet::new(),
            confirmed_updated_bars: HashSet::new(),
            confirmed_daily_bars: HashSet::new(),
            connected: false,
            pending: None,
            next_request_id: 0,
        }
    }

    pub fn add(
        &mut self,
        channel_key: &str,
        symbol: &str,
        feed_name: AlpacaSubscriptionFeed,
    ) -> SubscriptionEffects {
        let key = feed_key(symbol, feed_name);
        if !self.feeds.contains_key(&key) {
            self.feeds.insert(
                key.clone(),
                FeedEntry {
                    symbol: symbol.to_string(),
                    feed: feed_name,
                    members: BTreeMap::new(),
                    state: FeedState::Absent,
                },
            );
            self.feed_order.push(key.clone());
        }
        if let Some(entry) = self.feeds.get_mut(&key) {
            entry.members.insert(channel_key.to_string(), None);
        }
        self.members.insert(channel_key.to_string(), key);

        let mut effects = SubscriptionEffects::default();
        self.pump(&mut effects);
        effects
    }

    pub fn idle(&mut self, channel_key: &str, since_ms: i64) {
        if let Some(fkey) = self.members.get(channel_key)
            && let Some(entry) = self.feeds.get_mut(fkey)
        {
            entry
                .members
                .insert(channel_key.to_string(), Some(since_ms));
        }
    }

    pub fn remove(&mut self, channel_key: &str) -> SubscriptionEffects {
        if let Some(fkey) = self.members.remove(channel_key)
            && let Some(entry) = self.feeds.get_mut(&fkey)
        {
            entry.members.remove(channel_key);
        }
        self.discard_unused_feeds();
        let mut effects = SubscriptionEffects::default();
        self.pump(&mut effects);
        effects
    }

    pub fn status(&self, channel_key: &str) -> FeedMembershipStatus {
        let Some(fkey) = self.members.get(channel_key) else {
            return FeedMembershipStatus::Waiting;
        };
        let Some(entry) = self.feeds.get(fkey) else {
            return FeedMembershipStatus::Waiting;
        };
        if !self.connected {
            return FeedMembershipStatus::Waiting;
        }
        if let Some(pending) = &self.pending
            && pending.feed_key == *fkey
            && pending.action == FeedAction::Unsubscribe
        {
            return FeedMembershipStatus::Waiting;
        }
        match entry.state {
            FeedState::Absent => FeedMembershipStatus::Waiting,
            FeedState::Ready => FeedMembershipStatus::Ready,
            FeedState::Rejected => FeedMembershipStatus::Rejected,
        }
    }

    pub fn start(&mut self) -> SubscriptionEffects {
        self.connected = true;
        let mut effects = SubscriptionEffects::default();
        self.pump(&mut effects);
        effects
    }

    pub fn stop(&mut self) -> SubscriptionEffects {
        let mut effects = SubscriptionEffects::default();
        self.connected = false;
        self.finish_request(&mut effects);
        for entry in self.feeds.values_mut() {
            entry.state = FeedState::Absent;
        }
        self.confirmed_bars.clear();
        self.confirmed_updated_bars.clear();
        self.confirmed_daily_bars.clear();
        self.discard_unused_feeds();
        effects
    }

    pub fn on_deadline(&mut self, request_id: u64) -> SubscriptionEffects {
        let mut effects = SubscriptionEffects::default();
        if self.pending.as_ref().is_some_and(|p| p.id == request_id) {
            self.fail(&mut effects);
        }
        effects
    }

    pub fn on_send_failed(&mut self, request_id: u64) -> SubscriptionEffects {
        self.on_deadline(request_id)
    }

    pub fn receive(&mut self, controls: &[AlpacaWsControlMessage]) -> SubscriptionEffects {
        let mut effects = SubscriptionEffects::default();
        if !self.connected {
            return effects;
        }

        for control in controls {
            if !self.connected {
                break;
            }
            match control {
                AlpacaWsControlMessage::Subscription(snapshot) => {
                    self.acknowledge(snapshot, &mut effects);
                }
                AlpacaWsControlMessage::Error { code, msg }
                    if is_attributable_subscription_error(*code, msg) =>
                {
                    let can_isolate = self
                        .pending
                        .as_ref()
                        .is_some_and(|p| p.action == FeedAction::Subscribe && !p.partially_applied);
                    if !can_isolate {
                        self.fail(&mut effects);
                        continue;
                    }
                    if let Some(pending) = &self.pending
                        && let Some(entry) = self.feeds.get_mut(&pending.feed_key)
                    {
                        entry.state = FeedState::Rejected;
                    }
                    self.finish_request(&mut effects);
                    effects.changed = true;
                }
                AlpacaWsControlMessage::Error { .. } => {
                    self.fail(&mut effects);
                }
                AlpacaWsControlMessage::Connected | AlpacaWsControlMessage::Authenticated => {}
            }
        }

        self.pump(&mut effects);
        effects
    }

    fn confirmed_set(&self, stream: StreamKind) -> &HashSet<String> {
        match stream {
            StreamKind::Bars => &self.confirmed_bars,
            StreamKind::UpdatedBars => &self.confirmed_updated_bars,
            StreamKind::DailyBars => &self.confirmed_daily_bars,
        }
    }

    fn snapshot_contains(
        snapshot: &SubscriptionSnapshot,
        stream: StreamKind,
        symbol: &str,
    ) -> bool {
        let list = match stream {
            StreamKind::Bars => &snapshot.bars,
            StreamKind::UpdatedBars => &snapshot.updated_bars,
            StreamKind::DailyBars => &snapshot.daily_bars,
        };
        list.iter().any(|s| s == symbol)
    }

    fn snapshot_slice(snapshot: &SubscriptionSnapshot, stream: StreamKind) -> &[String] {
        match stream {
            StreamKind::Bars => &snapshot.bars,
            StreamKind::UpdatedBars => &snapshot.updated_bars,
            StreamKind::DailyBars => &snapshot.daily_bars,
        }
    }

    fn finish_request(&mut self, effects: &mut SubscriptionEffects) {
        if self.pending.take().is_some() {
            effects.cancel_deadline = true;
        }
    }

    fn fail(&mut self, effects: &mut SubscriptionEffects) {
        self.connected = false;
        self.finish_request(effects);
        effects.failed = true;
    }

    fn acknowledge(&mut self, snapshot: &SubscriptionSnapshot, effects: &mut SubscriptionEffects) {
        if !snapshot.complete {
            return;
        }

        // Only the pending operation may change the previously confirmed full state.
        for stream in ALL_STREAMS {
            let target_stream = self.pending.as_ref().is_some_and(|p| match p.feed {
                AlpacaSubscriptionFeed::Intraday => stream != StreamKind::DailyBars,
                AlpacaSubscriptionFeed::Daily => stream == StreamKind::DailyBars,
            });
            let pending_symbol = self.pending.as_ref().map(|p| p.symbol.as_str());
            let may_change =
                |symbol: &str| target_stream && pending_symbol.is_some_and(|ps| ps == symbol);

            let confirmed = self.confirmed_set(stream);
            let missing = confirmed.iter().any(|symbol| {
                !Self::snapshot_contains(snapshot, stream, symbol) && !may_change(symbol)
            });
            let unexpected = Self::snapshot_slice(snapshot, stream)
                .iter()
                .any(|symbol| !confirmed.contains(symbol) && !may_change(symbol));

            if missing || unexpected {
                self.fail(effects);
                return;
            }
        }

        let Some(pending) = self.pending.as_ref() else {
            return;
        };

        let streams: &[StreamKind] = match pending.feed {
            AlpacaSubscriptionFeed::Intraday => &[StreamKind::Bars, StreamKind::UpdatedBars],
            AlpacaSubscriptionFeed::Daily => &[StreamKind::DailyBars],
        };
        let symbol = pending.symbol.clone();
        let action = pending.action;
        let target_key = pending.feed_key.clone();

        let partially_applied = streams.iter().any(|&stream| {
            Self::snapshot_contains(snapshot, stream, &symbol)
                != self.confirmed_set(stream).contains(&symbol)
        });
        if let Some(p) = self.pending.as_mut() {
            p.partially_applied = partially_applied;
        }

        let expected_present = action == FeedAction::Subscribe;
        let fully_confirmed = streams
            .iter()
            .all(|&stream| Self::snapshot_contains(snapshot, stream, &symbol) == expected_present);

        if !fully_confirmed {
            return;
        }

        self.confirmed_bars = snapshot.bars.iter().cloned().collect();
        self.confirmed_updated_bars = snapshot.updated_bars.iter().cloned().collect();
        self.confirmed_daily_bars = snapshot.daily_bars.iter().cloned().collect();

        if let Some(entry) = self.feeds.get_mut(&target_key) {
            entry.state = if action == FeedAction::Subscribe {
                FeedState::Ready
            } else {
                FeedState::Absent
            };
        }

        self.finish_request(effects);
        effects.progress = true;
        effects.changed = true;
    }

    fn discard_unused_feeds(&mut self) {
        let pending_key = self.pending.as_ref().map(|p| p.feed_key.clone());
        self.feeds.retain(|key, entry| {
            !(entry.members.is_empty()
                && entry.state != FeedState::Ready
                && pending_key.as_deref() != Some(key.as_str()))
        });
        self.feed_order.retain(|key| self.feeds.contains_key(key));
    }

    fn evict_for_capacity(&mut self, incoming_symbol: &str, effects: &mut SubscriptionEffects) {
        let subscribed_symbols: HashSet<String> = self
            .feeds
            .values()
            .filter(|f| f.state == FeedState::Ready)
            .map(|f| f.symbol.clone())
            .collect();

        if subscribed_symbols.contains(incoming_symbol)
            || subscribed_symbols.len() < self.max_symbols
        {
            return;
        }

        let mut idle_candidates: Vec<(String, i64)> = Vec::new();
        for symbol in &subscribed_symbols {
            let mut idle_times: Vec<Option<i64>> = Vec::new();
            for entry in self.feeds.values() {
                if entry.symbol == *symbol {
                    idle_times.extend(entry.members.values().copied());
                }
            }
            if !idle_times.is_empty() && idle_times.iter().all(Option::is_some) {
                let oldest = idle_times.into_iter().flatten().min().unwrap_or(i64::MAX);
                idle_candidates.push((symbol.clone(), oldest));
            }
        }

        idle_candidates.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        let Some((victim, _)) = idle_candidates.first().cloned() else {
            return;
        };

        let mut evicted = Vec::new();
        for entry in self.feeds.values_mut() {
            if entry.symbol != victim {
                continue;
            }
            for channel_key in entry.members.keys() {
                evicted.push(channel_key.clone());
                self.members.remove(channel_key);
            }
            entry.members.clear();
        }
        effects.evicted_channels.extend(evicted);
    }

    fn first_feed_matching(&self, predicate: impl Fn(&FeedEntry) -> bool) -> Option<String> {
        self.feed_order.iter().find_map(|key| {
            let entry = self.feeds.get(key)?;
            predicate(entry).then(|| key.clone())
        })
    }

    fn pump(&mut self, effects: &mut SubscriptionEffects) {
        if !self.connected || self.pending.is_some() {
            return;
        }
        self.discard_unused_feeds();

        let mut target_key =
            self.first_feed_matching(|f| f.state == FeedState::Ready && f.members.is_empty());
        let mut action = FeedAction::Unsubscribe;

        if target_key.is_none() {
            let Some(incoming_key) =
                self.first_feed_matching(|f| f.state == FeedState::Absent && !f.members.is_empty())
            else {
                return;
            };
            let incoming_symbol = self
                .feeds
                .get(&incoming_key)
                .map(|f| f.symbol.clone())
                .unwrap_or_default();
            self.evict_for_capacity(&incoming_symbol, effects);

            if let Some(removal_key) =
                self.first_feed_matching(|f| f.state == FeedState::Ready && f.members.is_empty())
            {
                target_key = Some(removal_key);
            } else {
                target_key = Some(incoming_key);
                action = FeedAction::Subscribe;
            }
        }

        let Some(fkey) = target_key else {
            return;
        };
        let Some(entry) = self.feeds.get(&fkey) else {
            return;
        };

        self.next_request_id += 1;
        let request_id = self.next_request_id;
        let request = AlpacaFeedRequest {
            action,
            symbol: entry.symbol.clone(),
            feed: entry.feed,
        };
        self.pending = Some(PendingRequest {
            id: request_id,
            action,
            symbol: entry.symbol.clone(),
            feed: entry.feed,
            feed_key: fkey,
            partially_applied: false,
        });
        effects.send = Some((request_id, request));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(
        bars: &[&str],
        updated_bars: &[&str],
        daily_bars: &[&str],
    ) -> AlpacaWsControlMessage {
        AlpacaWsControlMessage::Subscription(SubscriptionSnapshot {
            bars: bars.iter().map(|s| (*s).to_string()).collect(),
            updated_bars: updated_bars.iter().map(|s| (*s).to_string()).collect(),
            daily_bars: daily_bars.iter().map(|s| (*s).to_string()).collect(),
            complete: true,
        })
    }

    #[test]
    fn requires_both_bars_and_updated_bars_for_intraday_readiness_and_ignores_partial_or_unrelated_acks()
     {
        let mut state = AlpacaSubscriptionState::new(30);
        state.add("NASDAQ:TSLA|1H", "TSLA", AlpacaSubscriptionFeed::Intraday);
        state.add("NASDAQ:MSFT|1H", "MSFT", AlpacaSubscriptionFeed::Intraday);

        let started = state.start();
        assert_eq!(
            started.send,
            Some((
                1,
                AlpacaFeedRequest {
                    action: FeedAction::Subscribe,
                    symbol: "TSLA".to_string(),
                    feed: AlpacaSubscriptionFeed::Intraday,
                }
            ))
        );
        assert_eq!(
            state.status("NASDAQ:TSLA|1H"),
            FeedMembershipStatus::Waiting
        );

        // Partial ack (only bars, missing updatedBars) must NOT advance readiness or queue
        let partial = state.receive(&[snapshot(&["TSLA"], &[], &[])]);
        assert!(!partial.failed);
        assert!(!partial.progress);
        assert!(partial.send.is_none());
        assert_eq!(
            state.status("NASDAQ:TSLA|1H"),
            FeedMembershipStatus::Waiting
        );

        // Unrelated empty ack matching confirmed state must NOT advance queue
        let unrelated = state.receive(&[snapshot(&[], &[], &[])]);
        assert!(!unrelated.failed);
        assert!(!unrelated.progress);
        assert!(unrelated.send.is_none());

        // Complete ack with both bars and updatedBars marks TSLA ready and sends MSFT next
        let confirmed = state.receive(&[snapshot(&["TSLA"], &["TSLA"], &[])]);
        assert!(!confirmed.failed);
        assert!(confirmed.progress);
        assert!(confirmed.changed);
        assert!(confirmed.cancel_deadline);
        assert_eq!(state.status("NASDAQ:TSLA|1H"), FeedMembershipStatus::Ready);
        assert_eq!(
            confirmed.send,
            Some((
                2,
                AlpacaFeedRequest {
                    action: FeedAction::Subscribe,
                    symbol: "MSFT".to_string(),
                    feed: AlpacaSubscriptionFeed::Intraday,
                }
            ))
        );
    }

    #[test]
    fn isolates_attributable_rejection_and_shares_it_across_sibling_timeframes() {
        let mut state = AlpacaSubscriptionState::new(30);
        state.add("NASDAQ:TSLA|1H", "TSLA", AlpacaSubscriptionFeed::Intraday);
        state.add("NASDAQ:TSLA|4H", "TSLA", AlpacaSubscriptionFeed::Intraday);
        state.add("NASDAQ:MSFT|1H", "MSFT", AlpacaSubscriptionFeed::Intraday);

        let started = state.start();
        assert_eq!(started.send.as_ref().unwrap().1.symbol, "TSLA");

        let rejected = state.receive(&[AlpacaWsControlMessage::Error {
            code: 405,
            msg: "symbol limit exceeded".to_string(),
        }]);
        assert!(!rejected.failed);
        assert!(rejected.changed);
        assert!(rejected.cancel_deadline);
        assert_eq!(
            state.status("NASDAQ:TSLA|1H"),
            FeedMembershipStatus::Rejected
        );
        assert_eq!(
            state.status("NASDAQ:TSLA|4H"),
            FeedMembershipStatus::Rejected
        );
        assert_eq!(rejected.send.as_ref().unwrap().1.symbol, "MSFT");

        // Later sibling joining rejected feed sees Rejected immediately without re-sending
        let late = state.add(
            "NASDAQ:TSLA|1H:late",
            "TSLA",
            AlpacaSubscriptionFeed::Intraday,
        );
        assert!(late.send.is_none());
        assert_eq!(
            state.status("NASDAQ:TSLA|1H:late"),
            FeedMembershipStatus::Rejected
        );
    }

    #[test]
    fn triggers_recovery_on_contradictory_snapshot_partial_error_or_deadline_timeout() {
        // Contradictory snapshot dropping an already confirmed feed
        let mut state = AlpacaSubscriptionState::new(30);
        state.add("NASDAQ:AAPL|1H", "AAPL", AlpacaSubscriptionFeed::Intraday);
        state.add("NASDAQ:MSFT|1H", "MSFT", AlpacaSubscriptionFeed::Intraday);
        state.start();
        state.receive(&[snapshot(&["AAPL"], &["AAPL"], &[])]);

        let contradictory = state.receive(&[snapshot(&[], &[], &["MSFT"])]);
        assert!(contradictory.failed);

        // Error after partial subscription triggers recovery instead of assuming rollback
        let mut state2 = AlpacaSubscriptionState::new(30);
        state2.add("NASDAQ:TSLA|1H", "TSLA", AlpacaSubscriptionFeed::Intraday);
        state2.start();
        state2.receive(&[snapshot(&["TSLA"], &[], &[])]);
        let after_partial = state2.receive(&[AlpacaWsControlMessage::Error {
            code: 405,
            msg: "symbol limit exceeded".to_string(),
        }]);
        assert!(after_partial.failed);

        // Obsolete deadline id is ignored; active deadline id triggers failure
        let mut state3 = AlpacaSubscriptionState::new(30);
        state3.add("NASDAQ:AAPL|1H", "AAPL", AlpacaSubscriptionFeed::Intraday);
        let started = state3.start();
        let req_id = started.send.unwrap().0;
        assert!(!state3.on_deadline(req_id + 99).failed);
        assert!(state3.on_deadline(req_id).failed);
    }
}
