use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;
use tokio::time::Instant;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{Timeframe, parse_instrument_id};
use crate::providers::alpaca::is_alpaca_instrument;

use super::frame::{BoundedRecordQueue, EnqueueError};
use super::source::{
    LiveRecordSink, LiveSinkTarget, LiveSource, LiveSubscriptionGuard, PushResult,
};
use super::types::{
    LiveDeliveryBudgets, LiveFrame, LiveHealth, LiveRecord, LiveResyncReason, LiveToken,
    SubscribeLiveResponse, validate_ack_sequence, validate_subscribe_target,
};

/// Transport sink for delivering ordered `LiveFrame`s to a window's Tauri `Channel`.
pub trait FrameSender: Send + Sync {
    fn send(&self, frame: LiveFrame) -> Result<(), String>;
}

/// Real Tauri `Channel<LiveFrame>` adapter.
pub struct TauriChannelSender(pub tauri::ipc::Channel<LiveFrame>);

impl FrameSender for TauriChannelSender {
    fn send(&self, frame: LiveFrame) -> Result<(), String> {
        self.0.send(frame).map_err(|err| err.to_string())
    }
}

#[derive(Debug, Clone)]
struct TerminalHealth {
    token: LiveToken,
    reason: LiveResyncReason,
}

#[derive(Default)]
struct WindowLiveState {
    document_epoch: u64,
    highest_generation: u64,
    active: Option<Arc<LiveSubscription>>,
    /// At most one small terminal health entry per window.
    terminal_health: Option<TerminalHealth>,
}

struct InFlightFrame {
    sequence: u64,
    deadline: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubscriptionTermination {
    Active,
    Cancelled,
    Expired,
    ResyncRequired(LiveResyncReason),
}

struct SubscriptionState {
    queue: BoundedRecordQueue,
    sender: Option<Box<dyn FrameSender>>,
    guard: Option<LiveSubscriptionGuard>,
    last_sent_seq: u64,
    last_acked_seq: u64,
    in_flight: Option<InFlightFrame>,
    lease_deadline: Instant,
    termination: SubscriptionTermination,
}

struct LiveSubscription {
    window_label: String,
    document_epoch: u64,
    token: LiveToken,
    instrument: String,
    timeframe: Timeframe,
    budgets: LiveDeliveryBudgets,
    registry: Arc<Mutex<HashMap<String, WindowLiveState>>>,
    state: Mutex<SubscriptionState>,
    notify: Notify,
}

struct NewSubscriptionParams {
    window_label: String,
    document_epoch: u64,
    token: LiveToken,
    instrument: String,
    timeframe: Timeframe,
    budgets: LiveDeliveryBudgets,
    sender: Box<dyn FrameSender>,
    registry: Arc<Mutex<HashMap<String, WindowLiveState>>>,
    now: Instant,
}

impl LiveSubscription {
    fn new(params: NewSubscriptionParams) -> Self {
        let queue = BoundedRecordQueue::new(params.token.clone(), params.budgets);
        Self {
            window_label: params.window_label,
            document_epoch: params.document_epoch,
            token: params.token,
            instrument: params.instrument,
            timeframe: params.timeframe,
            budgets: params.budgets,
            registry: params.registry,
            state: Mutex::new(SubscriptionState {
                queue,
                sender: Some(params.sender),
                guard: None,
                last_sent_seq: 0,
                last_acked_seq: 0,
                in_flight: None,
                lease_deadline: params.now + params.budgets.subscription_lease,
                termination: SubscriptionTermination::Active,
            }),
            notify: Notify::new(),
        }
    }

    #[cfg(test)]
    fn is_active(&self) -> bool {
        let guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.termination == SubscriptionTermination::Active
    }

    /// Attaches the acquired upstream guard. If the subscription already terminated
    /// (for example due to cancellation or overflow during replay), releases the
    /// guard immediately outside any lock.
    fn install_guard(&self, hub_guard: LiveSubscriptionGuard) {
        let should_release_now = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.termination == SubscriptionTermination::Active {
                state.guard = Some(hub_guard.clone());
                false
            } else {
                true
            }
        };

        if should_release_now {
            hub_guard.release();
        }
    }

    /// Cancels this subscription and immediately releases its hub guard, pending
    /// records, and Channel sender clone. Safe to call multiple times.
    fn cancel_and_release(&self) {
        let (hub_guard, sender) = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.termination == SubscriptionTermination::Active {
                state.termination = SubscriptionTermination::Cancelled;
            }
            state.queue.clear();
            state.in_flight = None;
            (state.guard.take(), state.sender.take())
        };

        drop(sender);
        if let Some(hub_guard) = hub_guard {
            hub_guard.release();
        }
        self.notify.notify_one();
    }

    /// Transitions an active subscription to a terminal state (`ResyncRequired` or `Expired`),
    /// releases all resources outside locks, and records terminal health in the window registry.
    fn terminate(&self, termination: SubscriptionTermination) {
        let (transitioned, hub_guard, sender) = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.termination != SubscriptionTermination::Active {
                return;
            }
            state.termination = termination;
            state.queue.clear();
            state.in_flight = None;
            (true, state.guard.take(), state.sender.take())
        };

        if !transitioned {
            return;
        }

        // Release Channel clone and hub guard outside all locks.
        drop(sender);
        if let Some(hub_guard) = hub_guard {
            hub_guard.release();
        }

        // Update registry (strict lock order: never hold `self.state` while locking `self.registry`).
        {
            let mut registry = self
                .registry
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(window) = registry.get_mut(&self.window_label)
                && window.document_epoch == self.document_epoch
            {
                let is_current = window
                    .active
                    .as_ref()
                    .is_some_and(|active| active.token == self.token);
                if is_current {
                    window.active = None;
                    if let SubscriptionTermination::ResyncRequired(reason) = termination {
                        window.terminal_health = Some(TerminalHealth {
                            token: self.token.clone(),
                            reason,
                        });
                    }
                }
            }
        }

        self.notify.notify_one();
    }

    fn handle_ack(&self, sequence: u64, now: Instant) -> Result<LiveHealth, IpcError> {
        let outcome = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());

            match state.termination {
                SubscriptionTermination::ResyncRequired(reason) => {
                    return Ok(LiveHealth::ResyncRequired { reason });
                }
                SubscriptionTermination::Cancelled | SubscriptionTermination::Expired => {
                    return Ok(LiveHealth::Expired);
                }
                SubscriptionTermination::Active => {}
            }

            if now >= state.lease_deadline {
                Some(SubscriptionTermination::Expired)
            } else if state
                .in_flight
                .as_ref()
                .is_some_and(|frame| now >= frame.deadline)
            {
                Some(SubscriptionTermination::ResyncRequired(
                    LiveResyncReason::AckTimeout,
                ))
            } else if sequence > state.last_sent_seq {
                // Future sequence is invalid_input and MUST NOT renew the lease.
                return Err(IpcError::new(
                    IpcErrorCode::InvalidInput,
                    "Acknowledgement sequence exceeds the last sent frame sequence.",
                ));
            } else {
                // Valid sequence (0..=last_sent_seq): renew lease.
                state.lease_deadline = now + self.budgets.subscription_lease;
                if let Some(in_flight) = &state.in_flight
                    && sequence >= in_flight.sequence
                {
                    state.last_acked_seq = state.last_acked_seq.max(sequence);
                    state.in_flight = None;
                }
                None
            }
        };

        if let Some(term) = outcome {
            self.terminate(term);
            return Ok(match term {
                SubscriptionTermination::ResyncRequired(reason) => {
                    LiveHealth::ResyncRequired { reason }
                }
                _ => LiveHealth::Expired,
            });
        }

        // Wake sender task so it can flush the next pending frame or refresh its lease timer.
        self.notify.notify_one();
        Ok(LiveHealth::Active)
    }

    /// Runs the single per-subscription sender loop until cancelled, expired, or resync_required.
    async fn run_sender_loop(self: Arc<Self>) {
        loop {
            enum Step {
                Send { frame: LiveFrame },
                SleepUntil(Instant),
                Terminate(SubscriptionTermination),
                Exit,
            }

            let step = {
                let mut state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());

                if state.termination != SubscriptionTermination::Active {
                    Step::Exit
                } else {
                    let now = Instant::now();
                    if now >= state.lease_deadline {
                        Step::Terminate(SubscriptionTermination::Expired)
                    } else if state
                        .in_flight
                        .as_ref()
                        .is_some_and(|frame| now >= frame.deadline)
                    {
                        Step::Terminate(SubscriptionTermination::ResyncRequired(
                            LiveResyncReason::AckTimeout,
                        ))
                    } else if state.in_flight.is_none() && !state.queue.is_empty() {
                        let next_seq = state.last_sent_seq + 1;
                        match state.queue.pop_next_frame(next_seq) {
                            Ok(Some(frame)) => {
                                state.last_sent_seq = next_seq;
                                state.in_flight = Some(InFlightFrame {
                                    sequence: next_seq,
                                    deadline: now + self.budgets.frame_ack_deadline,
                                });
                                Step::Send { frame }
                            }
                            Ok(None) => Step::SleepUntil(state.lease_deadline),
                            Err(EnqueueError::Overflow | EnqueueError::SerializationFailed) => {
                                Step::Terminate(SubscriptionTermination::ResyncRequired(
                                    LiveResyncReason::Overflow,
                                ))
                            }
                        }
                    } else {
                        let next_deadline = match &state.in_flight {
                            Some(in_flight) => state.lease_deadline.min(in_flight.deadline),
                            None => state.lease_deadline,
                        };
                        Step::SleepUntil(next_deadline)
                    }
                }
            };

            match step {
                Step::Exit => break,
                Step::Terminate(term) => {
                    self.terminate(term);
                    break;
                }
                Step::Send { frame } => {
                    // Send outside all locks by temporarily taking or invoking sender.
                    // We move the Box<dyn FrameSender> out during send and restore it
                    // if the subscription is still active, so Channel::send never runs
                    // under any mutex and dropping the subscription still drops the Channel.
                    let sender_opt = {
                        let mut state = self
                            .state
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        if state.termination == SubscriptionTermination::Active {
                            state.sender.take()
                        } else {
                            None
                        }
                    };

                    let Some(sender) = sender_opt else {
                        break;
                    };

                    let send_result = sender.send(frame);

                    // Restore sender only if still active and send succeeded; otherwise drop it.
                    let send_failed = send_result.is_err();
                    if !send_failed {
                        let mut state = self
                            .state
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        if state.termination == SubscriptionTermination::Active {
                            state.sender = Some(sender);
                        } else {
                            drop(state);
                            drop(sender);
                            break;
                        }
                    } else {
                        drop(sender);
                        self.terminate(SubscriptionTermination::ResyncRequired(
                            LiveResyncReason::DeliveryFailure,
                        ));
                        break;
                    }
                }
                Step::SleepUntil(deadline) => {
                    tokio::select! {
                        biased;
                        () = self.notify.notified() => {}
                        () = tokio::time::sleep_until(deadline) => {}
                    }
                }
            }
        }

        // Ensure complete idempotent cleanup on exit.
        self.cancel_and_release();
    }
}

impl LiveSinkTarget for LiveSubscription {
    fn push_record(&self, record: LiveRecord) -> PushResult {
        if !record.is_valid_for(&self.instrument, self.timeframe) {
            return PushResult::InvalidRecord;
        }

        let enqueue_result = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());

            if state.termination != SubscriptionTermination::Active {
                return PushResult::Closed;
            }

            let next_seq = state.last_sent_seq + 1;
            state.queue.push(record, next_seq)
        };

        match enqueue_result {
            Ok(()) => {
                self.notify.notify_one();
                PushResult::Accepted
            }
            Err(EnqueueError::Overflow | EnqueueError::SerializationFailed) => {
                self.terminate(SubscriptionTermination::ResyncRequired(
                    LiveResyncReason::Overflow,
                ));
                PushResult::Overflow
            }
        }
    }
}

/// Manages per-window live subscriptions, token/document generations, bounded
/// acknowledged delivery, and lifecycle teardown.
pub struct LiveDeliveryManager {
    source: Arc<dyn LiveSource>,
    budgets: LiveDeliveryBudgets,
    windows: Arc<Mutex<HashMap<String, WindowLiveState>>>,
}

impl std::fmt::Debug for LiveDeliveryManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LiveDeliveryManager")
            .field("budgets", &self.budgets)
            .finish()
    }
}

impl LiveDeliveryManager {
    pub fn new(source: Arc<dyn LiveSource>, budgets: LiveDeliveryBudgets) -> Self {
        Self {
            source,
            budgets,
            windows: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_default_budgets(source: Arc<dyn LiveSource>) -> Self {
        Self::new(source, LiveDeliveryBudgets::default())
    }

    pub fn budgets(&self) -> LiveDeliveryBudgets {
        self.budgets
    }

    /// Registers a new token-scoped live subscription for `window_label`.
    ///
    /// - Validates token, instrument, and timeframe.
    /// - Rejects older/equal generations as `subscription_superseded`.
    /// - Releases any prior subscription before attaching the replacement.
    /// - Never holds the registry lock across async attachment or Channel sends.
    pub async fn subscribe_live(
        &self,
        window_label: &str,
        token: LiveToken,
        instrument: &str,
        timeframe: &str,
        sender: Box<dyn FrameSender>,
    ) -> Result<SubscribeLiveResponse, IpcError> {
        token.validate()?;
        let (normalized_instrument, parsed_timeframe) =
            validate_subscribe_target(instrument, timeframe)?;

        let now = Instant::now();
        let (sub, previous, epoch) = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let window = windows.entry(window_label.to_string()).or_default();

            if token.generation <= window.highest_generation {
                return Err(IpcError::new(
                    IpcErrorCode::SubscriptionSuperseded,
                    "Live subscription generation is older than or equal to the latest generation.",
                ));
            }

            window.highest_generation = token.generation;
            window.terminal_health = None;
            let epoch = window.document_epoch;
            let previous = window.active.take();

            let sub = Arc::new(LiveSubscription::new(NewSubscriptionParams {
                window_label: window_label.to_string(),
                document_epoch: epoch,
                token: token.clone(),
                instrument: normalized_instrument.clone(),
                timeframe: parsed_timeframe,
                budgets: self.budgets,
                sender,
                registry: Arc::clone(&self.windows),
                now,
            }));
            window.active = Some(Arc::clone(&sub));
            (sub, previous, epoch)
        };

        // Release previous subscription outside the registry lock before attaching replacement.
        if let Some(prev) = previous {
            prev.cancel_and_release();
        }

        // Spawn the sender task before `attach` so synchronous/immediate replay can be delivered
        // even before `subscribe_live` resolves.
        let sender_sub = Arc::clone(&sub);
        tokio::spawn(async move {
            sender_sub.run_sender_loop().await;
        });

        let sink = LiveRecordSink::new(Arc::downgrade(&sub) as _);
        match self
            .source
            .attach(&normalized_instrument, parsed_timeframe, sink)
            .await
        {
            Ok(hub_guard) => {
                // Recheck document epoch, active ownership, and cancellation after async attach.
                let still_owner = {
                    let windows = self
                        .windows
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    windows.get(window_label).is_some_and(|window| {
                        window.document_epoch == epoch
                            && (window
                                .active
                                .as_ref()
                                .is_some_and(|active| Arc::ptr_eq(active, &sub))
                                || window
                                    .terminal_health
                                    .as_ref()
                                    .is_some_and(|term| term.token == token))
                    })
                };

                if !still_owner {
                    hub_guard.release();
                    sub.cancel_and_release();
                    return Err(IpcError::new(
                        IpcErrorCode::SubscriptionSuperseded,
                        "Live subscription was superseded or cancelled during attachment.",
                    ));
                }

                sub.install_guard(hub_guard);
                Ok(SubscribeLiveResponse {
                    subscription: token,
                })
            }
            Err(err) => {
                // Failed replacement must leave no phantom active subscription.
                {
                    let mut windows = self
                        .windows
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if let Some(window) = windows.get_mut(window_label)
                        && window.document_epoch == epoch
                        && window
                            .active
                            .as_ref()
                            .is_some_and(|active| Arc::ptr_eq(active, &sub))
                    {
                        window.active = None;
                    }
                }
                sub.cancel_and_release();
                Err(err)
            }
        }
    }

    /// Acknowledges applied frames up to `sequence` (or `0` for initial idle health check)
    /// and returns the subscription's current `LiveHealth`.
    pub fn ack_live(
        &self,
        window_label: &str,
        token: &LiveToken,
        sequence: u64,
    ) -> Result<LiveHealth, IpcError> {
        token.validate()?;
        validate_ack_sequence(sequence)?;

        let active_sub = {
            let windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(window) = windows.get(window_label) else {
                return Ok(LiveHealth::Expired);
            };

            // Terminal health is checked BEFORE sequence handling.
            if let Some(terminal) = &window.terminal_health
                && terminal.token == *token
            {
                return Ok(LiveHealth::ResyncRequired {
                    reason: terminal.reason,
                });
            }

            match &window.active {
                Some(active) if active.token == *token => Arc::clone(active),
                _ => return Ok(LiveHealth::Expired),
            }
        };

        active_sub.handle_ack(sequence, Instant::now())
    }

    /// Idempotently unsubscribes the matching token in `window_label`.
    /// Never affects a newer replacement subscription and retains `highest_generation`.
    pub fn unsubscribe_live(&self, window_label: &str, token: &LiveToken) -> Result<(), IpcError> {
        token.validate()?;

        let removed = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(window) = windows.get_mut(window_label) else {
                return Ok(());
            };

            if window
                .terminal_health
                .as_ref()
                .is_some_and(|term| term.token == *token)
            {
                window.terminal_health = None;
            }

            if window
                .active
                .as_ref()
                .is_some_and(|active| active.token == *token)
            {
                window.active.take()
            } else {
                None
            }
        };

        if let Some(sub) = removed {
            sub.cancel_and_release();
        }
        Ok(())
    }

    /// Called on WebView top-level page-load start.
    /// Invalidates the document epoch, resets generation tracking for the next document,
    /// clears terminal health, and cancels any active/pending subscription.
    pub fn on_page_load_started(&self, window_label: &str) {
        let removed = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let window = windows.entry(window_label.to_string()).or_default();
            window.document_epoch = window.document_epoch.saturating_add(1);
            window.highest_generation = 0;
            window.terminal_health = None;
            window.active.take()
        };

        if let Some(sub) = removed {
            sub.cancel_and_release();
        }
    }

    /// Called when a window is destroyed. Releases its subscription and removes window state.
    pub fn on_window_destroyed(&self, window_label: &str) {
        let removed = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            windows
                .remove(window_label)
                .and_then(|mut window| window.active.take())
        };

        if let Some(sub) = removed {
            sub.cancel_and_release();
        }
    }

    /// Invalidates all active subscriptions whose normalized instrument matches `predicate`,
    /// immediately discarding any queued frames and releasing upstream hub handles outside locks.
    pub fn invalidate_subscriptions_where<F>(&self, predicate: F) -> usize
    where
        F: Fn(&str) -> bool,
    {
        let removed: Vec<Arc<LiveSubscription>> = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut taken = Vec::new();
            for window in windows.values_mut() {
                if window
                    .active
                    .as_ref()
                    .is_some_and(|active| predicate(&active.instrument))
                    && let Some(sub) = window.active.take()
                {
                    taken.push(sub);
                }
            }
            taken
        };

        let count = removed.len();
        for sub in removed {
            sub.cancel_and_release();
        }
        count
    }

    /// Invalidates all active Alpaca Stock live subscriptions while preserving Kraken sessions.
    pub fn invalidate_alpaca_subscriptions(&self) -> usize {
        self.invalidate_subscriptions_where(|instrument| {
            parse_instrument_id(instrument).is_some_and(|parsed| is_alpaca_instrument(&parsed))
        })
    }

    /// Called on application exit. Releases every active subscription across all windows.
    pub fn on_app_exit(&self) {
        let removed: Vec<Arc<LiveSubscription>> = {
            let mut windows = self
                .windows
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            windows
                .drain()
                .filter_map(|(_, mut window)| window.active.take())
                .collect()
        };

        for sub in removed {
            sub.cancel_and_release();
        }
    }

    /// Returns whether `window_label` currently holds an active subscription (test helper).
    #[cfg(test)]
    pub fn has_active_subscription(&self, window_label: &str) -> bool {
        let windows = self
            .windows
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        windows
            .get(window_label)
            .and_then(|w| w.active.as_ref())
            .is_some_and(|sub| sub.is_active())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    use tokio::sync::{Notify, oneshot};

    use super::*;
    use crate::live::source::{AttachFuture, DeterministicLiveSource};
    use crate::live::types::{ConnectionStatus, LiveOhlcUpdate, LiveVolumeMode};

    #[derive(Clone)]
    struct TestFrameSender {
        frames: Arc<Mutex<Vec<LiveFrame>>>,
        frame_notify: Arc<Notify>,
        fail_next: Arc<AtomicBool>,
        dropped: Arc<AtomicBool>,
    }

    type TestSenderTuple = (
        TestFrameSender,
        Arc<Mutex<Vec<LiveFrame>>>,
        Arc<Notify>,
        Arc<AtomicBool>,
    );

    impl TestFrameSender {
        fn new() -> TestSenderTuple {
            let frames = Arc::new(Mutex::new(Vec::new()));
            let frame_notify = Arc::new(Notify::new());
            let dropped = Arc::new(AtomicBool::new(false));
            let sender = Self {
                frames: Arc::clone(&frames),
                frame_notify: Arc::clone(&frame_notify),
                fail_next: Arc::new(AtomicBool::new(false)),
                dropped: Arc::clone(&dropped),
            };
            (sender, frames, frame_notify, dropped)
        }

        fn with_failure() -> (Self, Arc<AtomicBool>) {
            let (sender, _, _, dropped) = Self::new();
            sender.fail_next.store(true, Ordering::Release);
            (sender, dropped)
        }
    }

    impl Drop for TestFrameSender {
        fn drop(&mut self) {
            self.dropped.store(true, Ordering::Release);
        }
    }

    impl FrameSender for TestFrameSender {
        fn send(&self, frame: LiveFrame) -> Result<(), String> {
            if self.fail_next.load(Ordering::Acquire) {
                return Err("channel closed".to_string());
            }
            self.frames
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(frame);
            self.frame_notify.notify_waiters();
            Ok(())
        }
    }

    struct ControlledSource {
        sinks: Mutex<Vec<LiveRecordSink>>,
        released_count: Arc<AtomicUsize>,
        active_count: Arc<AtomicUsize>,
        fail_attach: AtomicBool,
        replay_records: Mutex<Vec<LiveRecord>>,
    }

    impl ControlledSource {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                sinks: Mutex::new(Vec::new()),
                released_count: Arc::new(AtomicUsize::new(0)),
                active_count: Arc::new(AtomicUsize::new(0)),
                fail_attach: AtomicBool::new(false),
                replay_records: Mutex::new(Vec::new()),
            })
        }

        fn latest_sink(&self) -> LiveRecordSink {
            self.sinks
                .lock()
                .unwrap()
                .last()
                .expect("at least one sink")
                .clone()
        }

        fn sink_at(&self, idx: usize) -> LiveRecordSink {
            self.sinks.lock().unwrap()[idx].clone()
        }
    }

    impl LiveSource for ControlledSource {
        fn attach<'a>(
            &'a self,
            _instrument: &'a str,
            _timeframe: Timeframe,
            sink: LiveRecordSink,
        ) -> AttachFuture<'a> {
            if self.fail_attach.load(Ordering::Acquire) {
                return Box::pin(async {
                    Err(IpcError::new(
                        IpcErrorCode::ProviderUnavailable,
                        "provider unavailable",
                    ))
                });
            }

            self.sinks.lock().unwrap().push(sink.clone());
            self.active_count.fetch_add(1, Ordering::AcqRel);
            let active = Arc::clone(&self.active_count);
            let released = Arc::clone(&self.released_count);
            let replay = self.replay_records.lock().unwrap().clone();

            Box::pin(async move {
                let guard = LiveSubscriptionGuard::new(move || {
                    active.fetch_sub(1, Ordering::AcqRel);
                    released.fetch_add(1, Ordering::AcqRel);
                });
                for record in replay {
                    let _ = sink.push(record);
                }
                Ok(guard)
            })
        }
    }

    fn token(id: &str, generation: u64) -> LiveToken {
        LiveToken {
            id: id.to_string(),
            generation,
        }
    }

    fn ohlc_record(instrument: &str, timeframe: Timeframe, open_time: i64) -> LiveRecord {
        LiveRecord::Ohlc {
            update: LiveOhlcUpdate {
                instrument: instrument.to_string(),
                timeframe,
                volume_mode: LiveVolumeMode::Total,
                open_time,
                open: 42000.0,
                high: 42100.0,
                low: 41900.0,
                close: 42050.0,
                volume: 5.0,
                partial_volume: None,
            },
        }
    }

    async fn wait_for_frames(
        frames: &Arc<Mutex<Vec<LiveFrame>>>,
        notify: &Arc<Notify>,
        expected: usize,
    ) {
        for _ in 0..100 {
            if frames.lock().unwrap().len() >= expected {
                return;
            }
            tokio::select! {
                () = notify.notified() => {}
                () = tokio::task::yield_now() => {}
            }
        }
        panic!(
            "timed out waiting for {expected} frames (got {})",
            frames.lock().unwrap().len()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn enforces_one_in_flight_frame_and_delivers_next_only_after_ack() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);
        let (sender, frames, notify, dropped) = TestFrameSender::new();

        let tok = token("sub-1", 1);
        manager
            .subscribe_live(
                "main",
                tok.clone(),
                "KRAKEN:BTC/USD",
                "1H",
                Box::new(sender),
            )
            .await
            .unwrap();

        let sink = source.latest_sink();
        // Push 40 records: first 32 go into frame 1, remaining 8 stay queued until frame 1 is acked.
        for i in 0..40 {
            assert_eq!(
                sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 1000 + i)),
                PushResult::Accepted
            );
        }

        wait_for_frames(&frames, &notify, 1).await;
        // Let tasks settle; frame 2 must NOT be sent while frame 1 is unacknowledged.
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        {
            let sent = frames.lock().unwrap();
            assert_eq!(sent.len(), 1);
            assert_eq!(sent[0].sequence, 1);
            assert_eq!(sent[0].records.len(), 32);
        }

        // Duplicate ack 0 does not release frame 2, but is harmless and returns Active.
        assert_eq!(manager.ack_live("main", &tok, 0), Ok(LiveHealth::Active));
        tokio::task::yield_now().await;
        assert_eq!(frames.lock().unwrap().len(), 1);

        // Future sequence ack is invalid_input.
        assert_eq!(
            manager.ack_live("main", &tok, 2).unwrap_err().code,
            IpcErrorCode::InvalidInput
        );

        // Acking sequence 1 immediately releases frame 2 with the remaining 8 records.
        assert_eq!(manager.ack_live("main", &tok, 1), Ok(LiveHealth::Active));
        wait_for_frames(&frames, &notify, 2).await;
        {
            let sent = frames.lock().unwrap();
            assert_eq!(sent.len(), 2);
            assert_eq!(sent[1].sequence, 2);
            assert_eq!(sent[1].records.len(), 8);
        }

        // Idempotent unsubscribe releases hub guard and drops Channel sender.
        manager.unsubscribe_live("main", &tok).unwrap();
        manager.unsubscribe_live("main", &tok).unwrap();
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert_eq!(source.active_count.load(Ordering::Acquire), 0);
        assert_eq!(source.released_count.load(Ordering::Acquire), 1);
        assert!(dropped.load(Ordering::Acquire));
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_consumer_overflow_terminates_releases_resources_and_reports_resync_required() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);
        let (sender, frames, notify, dropped) = TestFrameSender::new();

        let tok = token("sub-overflow", 1);
        manager
            .subscribe_live(
                "main",
                tok.clone(),
                "KRAKEN:BTC/USD",
                "1H",
                Box::new(sender),
            )
            .await
            .unwrap();

        let sink = source.latest_sink();
        // Trigger frame 1 (1 record in flight) and hold its ack.
        assert_eq!(
            sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 1)),
            PushResult::Accepted
        );
        wait_for_frames(&frames, &notify, 1).await;

        // Burst 256 pending records (fits) then the 257th overflows.
        for i in 2..=257 {
            assert_eq!(
                sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, i)),
                PushResult::Accepted
            );
        }
        assert_eq!(
            sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 258)),
            PushResult::Overflow
        );

        // Hub guard and Channel sender must be released immediately without waiting for ack.
        assert_eq!(source.active_count.load(Ordering::Acquire), 0);
        assert_eq!(source.released_count.load(Ordering::Acquire), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(dropped.load(Ordering::Acquire));
        assert!(!manager.has_active_subscription("main"));

        // Only the single already-sent frame was ever delivered.
        assert_eq!(frames.lock().unwrap().len(), 1);

        // Terminal health is checked BEFORE sequence handling (even with seq 999).
        assert_eq!(
            manager.ack_live("main", &tok, 999),
            Ok(LiveHealth::ResyncRequired {
                reason: LiveResyncReason::Overflow
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn frame_ack_deadline_expires_after_30s_and_reports_ack_timeout() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);
        let (sender, frames, notify, dropped) = TestFrameSender::new();

        let tok = token("sub-timeout", 1);
        manager
            .subscribe_live(
                "main",
                tok.clone(),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(sender),
            )
            .await
            .unwrap();

        let sink = source.latest_sink();
        assert_eq!(
            sink.push(LiveRecord::Status {
                status: ConnectionStatus::Live
            }),
            PushResult::Accepted
        );
        wait_for_frames(&frames, &notify, 1).await;

        // Still active at 29s
        tokio::time::advance(Duration::from_secs(29)).await;
        tokio::task::yield_now().await;
        assert!(manager.has_active_subscription("main"));

        // Exceeds 30s frame ack deadline
        tokio::time::advance(Duration::from_secs(2)).await;
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(!manager.has_active_subscription("main"));
        assert_eq!(source.active_count.load(Ordering::Acquire), 0);
        assert!(dropped.load(Ordering::Acquire));

        assert_eq!(
            manager.ack_live("main", &tok, 1),
            Ok(LiveHealth::ResyncRequired {
                reason: LiveResyncReason::AckTimeout
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn idle_ack_renews_60s_lease_and_no_traffic_lease_expires_cleanly() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);
        let (sender, _, _, dropped) = TestFrameSender::new();

        let tok = token("sub-lease", 1);
        manager
            .subscribe_live(
                "main",
                tok.clone(),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(sender),
            )
            .await
            .unwrap();

        // Advance 45s and renew with idle ack(0) -> still active after another 45s (90s total).
        tokio::time::advance(Duration::from_secs(45)).await;
        assert_eq!(manager.ack_live("main", &tok, 0), Ok(LiveHealth::Active));

        tokio::time::advance(Duration::from_secs(45)).await;
        assert!(manager.has_active_subscription("main"));

        // Future sequence ack must NOT renew the lease!
        assert_eq!(
            manager.ack_live("main", &tok, 5).unwrap_err().code,
            IpcErrorCode::InvalidInput
        );

        // Advance 16s more (total 61s since last valid ack) -> lease expires.
        tokio::time::advance(Duration::from_secs(16)).await;
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(!manager.has_active_subscription("main"));
        assert_eq!(source.active_count.load(Ordering::Acquire), 0);
        assert!(dropped.load(Ordering::Acquire));
        assert_eq!(manager.ack_live("main", &tok, 0), Ok(LiveHealth::Expired));
    }

    #[tokio::test(start_paused = true)]
    async fn channel_send_failure_terminates_with_delivery_failure() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);
        let (sender, dropped) = TestFrameSender::with_failure();

        let tok = token("sub-fail", 1);
        manager
            .subscribe_live(
                "main",
                tok.clone(),
                "KRAKEN:BTC/USD",
                "1H",
                Box::new(sender),
            )
            .await
            .unwrap();

        let sink = source.latest_sink();
        assert_eq!(
            sink.push(LiveRecord::Status {
                status: ConnectionStatus::Live
            }),
            PushResult::Accepted
        );
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }

        assert!(!manager.has_active_subscription("main"));
        assert_eq!(source.active_count.load(Ordering::Acquire), 0);
        assert!(dropped.load(Ordering::Acquire));
        assert_eq!(
            manager.ack_live("main", &tok, 0),
            Ok(LiveHealth::ResyncRequired {
                reason: LiveResyncReason::DeliveryFailure
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn enforces_generation_monotonicity_replacement_and_old_token_isolation() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);

        let (s1, _, _, d1) = TestFrameSender::new();
        let t1 = token("sub-1", 2);
        manager
            .subscribe_live("main", t1.clone(), "KRAKEN:BTC/USD", "1H", Box::new(s1))
            .await
            .unwrap();

        // Older or equal generation rejected as subscription_superseded
        let (s_old, _, _, _) = TestFrameSender::new();
        assert_eq!(
            manager
                .subscribe_live(
                    "main",
                    token("sub-old", 2),
                    "KRAKEN:BTC/USD",
                    "1H",
                    Box::new(s_old)
                )
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::SubscriptionSuperseded
        );

        // Newer generation replaces t1 and releases t1's guard & Channel
        let (s2, _, _, d2) = TestFrameSender::new();
        let t2 = token("sub-2", 3);
        manager
            .subscribe_live("main", t2.clone(), "KRAKEN:ETH/USD", "1D", Box::new(s2))
            .await
            .unwrap();
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d1.load(Ordering::Acquire));
        assert!(!d2.load(Ordering::Acquire));
        assert_eq!(source.active_count.load(Ordering::Acquire), 1);
        assert_eq!(source.released_count.load(Ordering::Acquire), 1);

        // Late unsubscribe or ack for old token t1 cannot affect t2
        manager.unsubscribe_live("main", &t1).unwrap();
        assert_eq!(manager.ack_live("main", &t1, 0), Ok(LiveHealth::Expired));
        assert_eq!(manager.ack_live("main", &t2, 0), Ok(LiveHealth::Active));

        // Failed replacement leaves no phantom active subscription and retains highest generation
        source.fail_attach.store(true, Ordering::Release);
        let (s3, _, _, d3) = TestFrameSender::new();
        assert_eq!(
            manager
                .subscribe_live(
                    "main",
                    token("sub-3", 4),
                    "KRAKEN:BTC/USD",
                    "1H",
                    Box::new(s3)
                )
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::ProviderUnavailable
        );
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d2.load(Ordering::Acquire));
        assert!(d3.load(Ordering::Acquire));
        assert!(!manager.has_active_subscription("main"));

        // Generation 4 is still retained after failure
        source.fail_attach.store(false, Ordering::Release);
        let (s4, _, _, _) = TestFrameSender::new();
        assert_eq!(
            manager
                .subscribe_live(
                    "main",
                    token("sub-4", 4),
                    "KRAKEN:BTC/USD",
                    "1H",
                    Box::new(s4)
                )
                .await
                .unwrap_err()
                .code,
            IpcErrorCode::SubscriptionSuperseded
        );
    }

    #[tokio::test(start_paused = true)]
    async fn cancellation_during_async_attach_releases_acquired_guard_and_rejects_superseded() {
        struct GatedAttachSource {
            gate: Mutex<Option<oneshot::Receiver<()>>>,
            started: Arc<Notify>,
            released: Arc<AtomicUsize>,
        }

        impl LiveSource for GatedAttachSource {
            fn attach<'a>(
                &'a self,
                _instrument: &'a str,
                _timeframe: Timeframe,
                sink: LiveRecordSink,
            ) -> AttachFuture<'a> {
                let rx = self.gate.lock().unwrap().take().unwrap();
                let started = Arc::clone(&self.started);
                let released = Arc::clone(&self.released);
                Box::pin(async move {
                    // Synchronous replay before attach finishes
                    let _ = sink.push(LiveRecord::Status {
                        status: ConnectionStatus::Live,
                    });
                    started.notify_one();
                    let _ = rx.await;
                    Ok(LiveSubscriptionGuard::new(move || {
                        released.fetch_add(1, Ordering::AcqRel);
                    }))
                })
            }
        }

        let (tx, rx) = oneshot::channel();
        let started = Arc::new(Notify::new());
        let released = Arc::new(AtomicUsize::new(0));
        let source = Arc::new(GatedAttachSource {
            gate: Mutex::new(Some(rx)),
            started: Arc::clone(&started),
            released: Arc::clone(&released),
        });
        let manager = Arc::new(LiveDeliveryManager::with_default_budgets(source));

        let (s1, frames, notify, d1) = TestFrameSender::new();
        let mgr_clone = Arc::clone(&manager);
        let sub_task = tokio::spawn(async move {
            mgr_clone
                .subscribe_live(
                    "main",
                    token("sub-1", 1),
                    "KRAKEN:BTC/USD",
                    "1H",
                    Box::new(s1),
                )
                .await
        });

        started.notified().await;
        // Replay arrives even before subscribe_live resolves!
        wait_for_frames(&frames, &notify, 1).await;

        // Page-load starts while attach is still pending -> invalidates epoch & resets generation.
        manager.on_page_load_started("main");
        let _ = tx.send(());

        let result = sub_task.await.unwrap();
        assert_eq!(
            result.unwrap_err().code,
            IpcErrorCode::SubscriptionSuperseded
        );
        assert_eq!(released.load(Ordering::Acquire), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d1.load(Ordering::Acquire));
    }

    #[tokio::test(start_paused = true)]
    async fn page_load_window_destroy_and_app_exit_cleanup_all_subscriptions() {
        let source = Arc::new(DeterministicLiveSource::default());
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);

        let (s1, frames1, notify1, d1) = TestFrameSender::new();
        manager
            .subscribe_live(
                "main",
                token("sub-1", 5),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(s1),
            )
            .await
            .unwrap();
        wait_for_frames(&frames1, &notify1, 1).await;
        assert_eq!(source.active_handles(), 1);

        // Page load resets generation tracking so generation 1 is valid in the new document.
        manager.on_page_load_started("main");
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d1.load(Ordering::Acquire));
        assert_eq!(source.active_handles(), 0);

        let (s2, _, _, d2) = TestFrameSender::new();
        manager
            .subscribe_live(
                "main",
                token("sub-2", 1),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(s2),
            )
            .await
            .unwrap();
        assert_eq!(source.active_handles(), 1);

        // Window destroy cleans up
        manager.on_window_destroyed("main");
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d2.load(Ordering::Acquire));
        assert_eq!(source.active_handles(), 0);

        // App exit cleans up all windows
        let (s3, _, _, d3) = TestFrameSender::new();
        manager
            .subscribe_live(
                "main",
                token("sub-3", 1),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(s3),
            )
            .await
            .unwrap();
        manager.on_app_exit();
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        assert!(d3.load(Ordering::Acquire));
        assert_eq!(source.active_handles(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn slow_subscriber_isolation_does_not_block_or_affect_healthy_subscriber() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);

        let (slow_sender, slow_frames, slow_notify, _) = TestFrameSender::new();
        let (fast_sender, fast_frames, fast_notify, _) = TestFrameSender::new();

        let slow_tok = token("slow", 1);
        let fast_tok = token("fast", 1);

        manager
            .subscribe_live(
                "win-slow",
                slow_tok.clone(),
                "KRAKEN:BTC/USD",
                "1H",
                Box::new(slow_sender),
            )
            .await
            .unwrap();
        manager
            .subscribe_live(
                "win-fast",
                fast_tok.clone(),
                "KRAKEN:BTC/USD",
                "1H",
                Box::new(fast_sender),
            )
            .await
            .unwrap();

        let slow_sink = source.sink_at(0);
        let fast_sink = source.sink_at(1);

        // Trigger frame 1 on both; only fast acks.
        slow_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 1));
        fast_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 1));
        wait_for_frames(&slow_frames, &slow_notify, 1).await;
        wait_for_frames(&fast_frames, &fast_notify, 1).await;
        assert_eq!(
            manager.ack_live("win-fast", &fast_tok, 1),
            Ok(LiveHealth::Active)
        );

        // Overflow slow subscriber while continuing to deliver to fast subscriber.
        for i in 2..=258 {
            let _ = slow_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, i));
        }
        assert_eq!(
            fast_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::H1, 2)),
            PushResult::Accepted
        );
        wait_for_frames(&fast_frames, &fast_notify, 2).await;

        assert_eq!(
            manager.ack_live("win-slow", &slow_tok, 1),
            Ok(LiveHealth::ResyncRequired {
                reason: LiveResyncReason::Overflow
            })
        );
        assert_eq!(
            manager.ack_live("win-fast", &fast_tok, 2),
            Ok(LiveHealth::Active)
        );
    }

    #[tokio::test]
    async fn invalidate_alpaca_subscriptions_discards_queued_alpaca_frames_and_preserves_kraken() {
        let source = ControlledSource::new();
        let manager = LiveDeliveryManager::with_default_budgets(Arc::clone(&source) as _);

        let (aapl_sender, aapl_frames, aapl_notify, _) = TestFrameSender::new();
        let (btc_sender, btc_frames, btc_notify, _) = TestFrameSender::new();

        let aapl_tok = token("aapl-sub", 1);
        let btc_tok = token("btc-sub", 1);

        manager
            .subscribe_live(
                "win-stock",
                aapl_tok.clone(),
                "NASDAQ:AAPL",
                "1D",
                Box::new(aapl_sender),
            )
            .await
            .unwrap();
        manager
            .subscribe_live(
                "win-crypto",
                btc_tok.clone(),
                "KRAKEN:BTC/USD",
                "1D",
                Box::new(btc_sender),
            )
            .await
            .unwrap();

        let aapl_sink = source.sink_at(0);
        let btc_sink = source.sink_at(1);

        // Send frame 1 on AAPL (leaves it unacked) and queue frame 2 behind it.
        aapl_sink.push(ohlc_record("NASDAQ:AAPL", Timeframe::D1, 1));
        wait_for_frames(&aapl_frames, &aapl_notify, 1).await;
        aapl_sink.push(ohlc_record("NASDAQ:AAPL", Timeframe::D1, 2));

        // Send frame 1 on Kraken and ack it.
        btc_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::D1, 1));
        wait_for_frames(&btc_frames, &btc_notify, 1).await;
        assert_eq!(
            manager.ack_live("win-crypto", &btc_tok, 1),
            Ok(LiveHealth::Active)
        );

        // Invalidate Alpaca subscriptions (e.g. feed change or credential clear).
        assert_eq!(manager.invalidate_alpaca_subscriptions(), 1);

        // Old AAPL token is now Expired, its queued frame 2 was discarded, and pushing further records is Closed.
        assert_eq!(
            manager.ack_live("win-stock", &aapl_tok, 1),
            Ok(LiveHealth::Expired)
        );
        assert_eq!(aapl_frames.lock().unwrap().len(), 1);
        assert_eq!(
            aapl_sink.push(ohlc_record("NASDAQ:AAPL", Timeframe::D1, 3)),
            PushResult::Closed
        );

        // Kraken subscription remains completely unaffected and delivers frame 2.
        assert_eq!(
            btc_sink.push(ohlc_record("KRAKEN:BTC/USD", Timeframe::D1, 2)),
            PushResult::Accepted
        );
        wait_for_frames(&btc_frames, &btc_notify, 2).await;
        assert_eq!(
            manager.ack_live("win-crypto", &btc_tok, 2),
            Ok(LiveHealth::Active)
        );
    }
}
