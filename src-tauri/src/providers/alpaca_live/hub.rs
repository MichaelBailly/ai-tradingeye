use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};
use tokio::task::AbortHandle;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::live::source::AttachFuture;
use crate::live::{
    ConnectionStatus, LiveOhlcUpdate, LiveRecord, LiveRecordSink, LiveSource, LiveSubscriptionGuard,
};
use crate::market::{Timeframe, now_millis, parse_instrument_id};
use crate::provider_settings::AlpacaRuntimeConfig;
use crate::providers::alpaca::{AlpacaApiError, is_alpaca_instrument};

use super::aggregator::{AlpacaBarAggregator, AlpacaSubscriptionFeed, alpaca_feed_for_timeframe};
use super::clock::{
    AlpacaClockSnapshot, AlpacaMarketClock, HttpAlpacaMarketClock, resolve_alpaca_market_status,
};
use super::subscriptions::{
    ACKNOWLEDGEMENT_TIMEOUT, AlpacaFeedRequest, AlpacaSubscriptionState, FeedMembershipStatus,
    SubscriptionEffects,
};
use super::transport::{AlpacaWsTransport, SocketEvent, SocketHandle, TungsteniteAlpacaTransport};
use super::ws_protocol::{
    AlpacaWsControlMessage, build_auth_message, build_daily_subscription_message,
    build_intraday_subscription_message, get_alpaca_ws_url, parse_alpaca_ws_messages,
};

pub const DEFAULT_ALPACA_MAX_SYMBOLS: usize = 30;
pub const DEFAULT_TEARDOWN_GRACE: Duration = Duration::from_secs(5);
const COMMAND_CHANNEL_CAPACITY: usize = 256;
const SOCKET_EVENT_CHANNEL_CAPACITY: usize = 256;
const CLOCK_EVENT_CHANNEL_CAPACITY: usize = 32;
const TIMER_EVENT_CHANNEL_CAPACITY: usize = 128;
const MAX_BACKOFF_MS: u64 = 30_000;
const BASE_BACKOFF_MS: u64 = 1_000;
const MAX_CLOCK_TIMEOUT_MS: i64 = 2_147_483_647;

fn is_fatal_session_error(code: i64) -> bool {
    matches!(code, 401 | 402 | 404 | 406)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarketSession {
    Unknown,
    Open(ConnectionStatus),
    MarketClosed,
    ClockError,
}

fn backoff_duration(failed_attempts: u32) -> Duration {
    let shift = failed_attempts.min(10);
    let delay_ms = BASE_BACKOFF_MS
        .saturating_mul(1u64 << shift)
        .min(MAX_BACKOFF_MS);
    Duration::from_millis(delay_ms)
}

#[derive(Debug)]
enum HubCommand {
    Subscribe {
        instrument: String,
        timeframe: Timeframe,
        sink: LiveRecordSink,
        reply: oneshot::Sender<Result<LiveSubscriptionGuard, IpcError>>,
    },
    Unsubscribe {
        channel_key: String,
        listener_id: u64,
    },
    UpdateConfig {
        config: Option<AlpacaRuntimeConfig>,
        config_generation: Option<u64>,
        reply: Option<oneshot::Sender<Result<u64, IpcError>>>,
    },
    InvalidateChannel {
        instrument: String,
        timeframe: Timeframe,
        invalidation_gen: u64,
        reply: Option<oneshot::Sender<Result<u64, IpcError>>>,
    },
    Shutdown,
}

#[derive(Debug)]
enum TimerEvent {
    AckDeadline {
        socket_gen: u64,
        request_id: u64,
    },
    Reconnect {
        reconnect_gen: u64,
    },
    TeardownGrace {
        channel_key: String,
        teardown_gen: u64,
    },
    ClockTransition {
        clock_gen: u64,
    },
}

struct ChannelState {
    symbol: String,
    aggregator: AlpacaBarAggregator,
    listeners: HashMap<u64, LiveRecordSink>,
    latest: Option<LiveOhlcUpdate>,
    status: Option<ConnectionStatus>,
    invalidation_gen: u64,
    teardown_gen: u64,
    teardown_abort: Option<AbortHandle>,
}

struct ActiveSocket {
    generation: u64,
    is_reconnect: bool,
    handle: SocketHandle,
}

pub struct AlpacaLiveHubOptions {
    pub initial_config: Option<AlpacaRuntimeConfig>,
    pub ws_base_url_override: Option<String>,
    pub max_symbols: usize,
    pub teardown_grace: Duration,
    pub transport: Arc<dyn AlpacaWsTransport>,
    pub clock: Arc<dyn AlpacaMarketClock>,
    pub now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl Default for AlpacaLiveHubOptions {
    fn default() -> Self {
        Self {
            initial_config: None,
            ws_base_url_override: None,
            max_symbols: DEFAULT_ALPACA_MAX_SYMBOLS,
            teardown_grace: DEFAULT_TEARDOWN_GRACE,
            transport: Arc::new(TungsteniteAlpacaTransport::new()),
            clock: Arc::new(HttpAlpacaMarketClock::new(None)),
            now_ms: Arc::new(now_millis),
        }
    }
}

/// Handle to the single-owner bounded Alpaca live provider task.
///
/// The hub task owns all WebSocket generations, shared Ticker/feed subscription state,
/// per-Instrument/Timeframe aggregators, replay snapshots, and timers. It never touches SQLite.
#[derive(Clone)]
pub struct AlpacaLiveHub {
    cmd_tx: mpsc::Sender<HubCommand>,
}

impl std::fmt::Debug for AlpacaLiveHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AlpacaLiveHub").finish_non_exhaustive()
    }
}

impl AlpacaLiveHub {
    pub fn spawn(options: AlpacaLiveHubOptions) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel(COMMAND_CHANNEL_CAPACITY);
        let cmd_tx_for_task = cmd_tx.clone();
        let actor = AlpacaHubActor::new(options, cmd_tx_for_task);
        tokio::spawn(actor.run(cmd_rx));
        Self { cmd_tx }
    }

    pub fn spawn_on(handle: &tokio::runtime::Handle, options: AlpacaLiveHubOptions) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel(COMMAND_CHANNEL_CAPACITY);
        let cmd_tx_for_task = cmd_tx.clone();
        let actor = AlpacaHubActor::new(options, cmd_tx_for_task);
        handle.spawn(actor.run(cmd_rx));
        Self { cmd_tx }
    }

    pub fn update_config(&self, config: Option<AlpacaRuntimeConfig>) {
        self.send_update_config(config, None);
    }

    pub fn update_config_with_generation(
        &self,
        config: Option<AlpacaRuntimeConfig>,
        config_generation: u64,
    ) {
        self.send_update_config(config, Some(config_generation));
    }

    fn send_update_config(
        &self,
        config: Option<AlpacaRuntimeConfig>,
        config_generation: Option<u64>,
    ) {
        let cmd = HubCommand::UpdateConfig {
            config,
            config_generation,
            reply: None,
        };
        match self.cmd_tx.try_send(cmd) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(cmd)) => {
                let tx = self.cmd_tx.clone();
                tokio::spawn(async move {
                    let _ = tx.send(cmd).await;
                });
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {}
        }
    }

    /// Serializes a generation-fenced provider configuration change through the single-owner
    /// Alpaca live actor and awaits confirmation that the old socket was closed and replay/aggregation
    /// state was cleared before returning.
    pub async fn update_config_confirmed(
        &self,
        config: Option<AlpacaRuntimeConfig>,
        config_generation: u64,
    ) -> Result<u64, IpcError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(HubCommand::UpdateConfig {
                config,
                config_generation: Some(config_generation),
                reply: Some(reply_tx),
            })
            .await
            .map_err(|_| {
                IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Alpaca live stream configuration update could not be confirmed.",
                )
            })?;

        reply_rx.await.map_err(|_| {
            IpcError::new(
                IpcErrorCode::ProviderUnavailable,
                "Alpaca live stream configuration update was cancelled before confirmation.",
            )
        })?
    }

    pub fn invalidate_channel(&self, instrument: impl Into<String>, timeframe: Timeframe) {
        let cmd = HubCommand::InvalidateChannel {
            instrument: instrument.into(),
            timeframe,
            invalidation_gen: 0,
            reply: None,
        };
        match self.cmd_tx.try_send(cmd) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(cmd)) => {
                let tx = self.cmd_tx.clone();
                tokio::spawn(async move {
                    let _ = tx.send(cmd).await;
                });
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {}
        }
    }

    /// Serializes affected-channel replay/aggregation invalidation through the single-owner
    /// Alpaca live actor and awaits confirmation before returning.
    pub async fn invalidate_channel_confirmed(
        &self,
        instrument: impl Into<String>,
        timeframe: Timeframe,
        invalidation_gen: u64,
    ) -> Result<u64, IpcError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.cmd_tx
            .send(HubCommand::InvalidateChannel {
                instrument: instrument.into(),
                timeframe,
                invalidation_gen,
                reply: Some(reply_tx),
            })
            .await
            .map_err(|_| {
                IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Alpaca live stream invalidation could not be confirmed.",
                )
            })?;

        reply_rx.await.map_err(|_| {
            IpcError::new(
                IpcErrorCode::ProviderUnavailable,
                "Alpaca live stream invalidation was cancelled before confirmation.",
            )
        })?
    }

    pub fn shutdown(&self) {
        let _ = self.cmd_tx.try_send(HubCommand::Shutdown);
    }
}

impl LiveSource for AlpacaLiveHub {
    fn attach<'a>(
        &'a self,
        instrument: &'a str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> AttachFuture<'a> {
        let cmd_tx = self.cmd_tx.clone();
        let instrument = instrument.to_string();
        Box::pin(async move {
            let (reply_tx, reply_rx) = oneshot::channel();
            cmd_tx
                .send(HubCommand::Subscribe {
                    instrument,
                    timeframe,
                    sink,
                    reply: reply_tx,
                })
                .await
                .map_err(|_| {
                    IpcError::new(
                        IpcErrorCode::ProviderUnavailable,
                        "Alpaca live stream service is unavailable.",
                    )
                })?;

            reply_rx.await.map_err(|_| {
                IpcError::new(
                    IpcErrorCode::ProviderUnavailable,
                    "Alpaca live stream subscription was cancelled.",
                )
            })?
        })
    }
}

struct AlpacaHubActor {
    config: Option<AlpacaRuntimeConfig>,
    config_generation: u64,
    ws_base_url_override: Option<String>,
    teardown_grace: Duration,
    transport: Arc<dyn AlpacaWsTransport>,
    clock: Arc<dyn AlpacaMarketClock>,
    now_ms: Arc<dyn Fn() -> i64 + Send + Sync>,
    cmd_tx: mpsc::Sender<HubCommand>,
    socket_events_tx: mpsc::Sender<(u64, SocketEvent)>,
    socket_events_rx: Option<mpsc::Receiver<(u64, SocketEvent)>>,
    clock_events_tx: mpsc::Sender<(u64, Result<AlpacaClockSnapshot, AlpacaApiError>)>,
    clock_events_rx: Option<mpsc::Receiver<(u64, Result<AlpacaClockSnapshot, AlpacaApiError>)>>,
    timer_events_tx: mpsc::Sender<TimerEvent>,
    timer_events_rx: Option<mpsc::Receiver<TimerEvent>>,
    channels: HashMap<String, ChannelState>,
    subscriptions: AlpacaSubscriptionState,
    socket: Option<ActiveSocket>,
    next_socket_gen: u64,
    authenticated: bool,
    subscription_progress: bool,
    hub_status: Option<ConnectionStatus>,
    market_session: MarketSession,
    clock_gen: u64,
    clock_check_in_flight: bool,
    clock_fetch_abort: Option<AbortHandle>,
    clock_timer_abort: Option<AbortHandle>,
    failed_attempts: u32,
    reconnect_gen: u64,
    reconnect_abort: Option<AbortHandle>,
    ack_deadline_abort: Option<AbortHandle>,
    next_listener_id: u64,
    logical_idle_seq: i64,
}

impl AlpacaHubActor {
    fn new(options: AlpacaLiveHubOptions, cmd_tx: mpsc::Sender<HubCommand>) -> Self {
        let (socket_events_tx, socket_events_rx) = mpsc::channel(SOCKET_EVENT_CHANNEL_CAPACITY);
        let (clock_events_tx, clock_events_rx) = mpsc::channel(CLOCK_EVENT_CHANNEL_CAPACITY);
        let (timer_events_tx, timer_events_rx) = mpsc::channel(TIMER_EVENT_CHANNEL_CAPACITY);

        Self {
            config: options.initial_config,
            config_generation: 0,
            ws_base_url_override: options.ws_base_url_override,
            teardown_grace: options.teardown_grace,
            transport: options.transport,
            clock: options.clock,
            now_ms: options.now_ms,
            cmd_tx,
            socket_events_tx,
            socket_events_rx: Some(socket_events_rx),
            clock_events_tx,
            clock_events_rx: Some(clock_events_rx),
            timer_events_tx,
            timer_events_rx: Some(timer_events_rx),
            channels: HashMap::new(),
            subscriptions: AlpacaSubscriptionState::new(options.max_symbols),
            socket: None,
            next_socket_gen: 0,
            authenticated: false,
            subscription_progress: false,
            hub_status: None,
            market_session: MarketSession::Unknown,
            clock_gen: 0,
            clock_check_in_flight: false,
            clock_fetch_abort: None,
            clock_timer_abort: None,
            failed_attempts: 0,
            reconnect_gen: 0,
            reconnect_abort: None,
            ack_deadline_abort: None,
            next_listener_id: 0,
            logical_idle_seq: 0,
        }
    }

    async fn run(mut self, mut cmd_rx: mpsc::Receiver<HubCommand>) {
        let mut socket_events_rx = self
            .socket_events_rx
            .take()
            .expect("socket_events_rx initialized");
        let mut clock_events_rx = self
            .clock_events_rx
            .take()
            .expect("clock_events_rx initialized");
        let mut timer_events_rx = self
            .timer_events_rx
            .take()
            .expect("timer_events_rx initialized");

        loop {
            tokio::select! {
                cmd = cmd_rx.recv() => {
                    let Some(cmd) = cmd else {
                        self.shutdown();
                        break;
                    };
                    match cmd {
                        HubCommand::Subscribe { instrument, timeframe, sink, reply } => {
                            let result = self.handle_subscribe(&instrument, timeframe, sink);
                            let _ = reply.send(result);
                        }
                        HubCommand::Unsubscribe { channel_key, listener_id } => {
                            self.handle_unsubscribe(&channel_key, listener_id);
                        }
                        HubCommand::UpdateConfig {
                            config: next_config,
                            config_generation,
                            reply,
                        } => {
                            let confirmed_gen = self.handle_update_config(
                                next_config,
                                config_generation,
                                &mut socket_events_rx,
                            );
                            if let Some(reply) = reply {
                                let _ = reply.send(Ok(confirmed_gen));
                            }
                        }
                        HubCommand::InvalidateChannel {
                            instrument,
                            timeframe,
                            invalidation_gen,
                            reply,
                        } => {
                            // Drain any already-queued pre-invalidation socket frames before resetting
                            // so queued old-generation bars cannot enter the new baseline.
                            while let Ok((socket_gen, ev)) = socket_events_rx.try_recv() {
                                self.handle_socket_event(socket_gen, ev);
                            }
                            let confirmed_gen = self.handle_invalidate_channel(
                                &instrument,
                                timeframe,
                                invalidation_gen,
                            );
                            if let Some(reply) = reply {
                                let _ = reply.send(Ok(confirmed_gen));
                            }
                        }
                        HubCommand::Shutdown => {
                            self.shutdown();
                            break;
                        }
                    }
                }
                event = socket_events_rx.recv() => {
                    if let Some((socket_gen, ev)) = event {
                        self.handle_socket_event(socket_gen, ev);
                    }
                }
                clock_event = clock_events_rx.recv() => {
                    if let Some((clock_gen, result)) = clock_event {
                        self.handle_clock_result(clock_gen, result);
                    }
                }
                timer = timer_events_rx.recv() => {
                    if let Some(ev) = timer {
                        self.handle_timer_event(ev);
                    }
                }
            }
        }
    }

    fn cancel_clock_work(&mut self) {
        self.clock_gen += 1;
        self.clock_check_in_flight = false;
        if let Some(abort) = self.clock_fetch_abort.take() {
            abort.abort();
        }
        if let Some(abort) = self.clock_timer_abort.take() {
            abort.abort();
        }
    }

    fn shutdown(&mut self) {
        self.cancel_clock_work();
        self.close_socket_without_reconnect();
        for channel in self.channels.values_mut() {
            if let Some(abort) = channel.teardown_abort.take() {
                abort.abort();
            }
        }
        self.channels.clear();
        self.market_session = MarketSession::Unknown;
        self.hub_status = None;
    }

    fn handle_subscribe(
        &mut self,
        raw_instrument: &str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> Result<LiveSubscriptionGuard, IpcError> {
        let parsed = parse_instrument_id(raw_instrument).ok_or_else(|| {
            IpcError::new(
                IpcErrorCode::InvalidInput,
                "Invalid instrument identifier. Expected canonical <EXCHANGE>:<SYMBOL>.",
            )
        })?;
        if !is_alpaca_instrument(&parsed) {
            return Err(IpcError::new(
                IpcErrorCode::InvalidInput,
                format!(
                    "Instrument \"{}\" is not an Alpaca Stock instrument.",
                    parsed.id
                ),
            ));
        }

        if self.config.is_none() {
            return Err(IpcError::new(
                IpcErrorCode::ProviderUnavailable,
                "Configure Alpaca to continue.",
            ));
        }

        let key = format!("{}|{}", parsed.id, timeframe.as_str());
        let feed = alpaca_feed_for_timeframe(timeframe);

        let channel = self
            .channels
            .entry(key.clone())
            .or_insert_with(|| ChannelState {
                symbol: parsed.symbol.clone(),
                aggregator: AlpacaBarAggregator::new(parsed.id.clone(), timeframe),
                listeners: HashMap::new(),
                latest: None,
                status: None,
                invalidation_gen: 0,
                teardown_gen: 0,
                teardown_abort: None,
            });

        if let Some(abort) = channel.teardown_abort.take() {
            abort.abort();
        }
        channel.teardown_gen += 1;

        self.next_listener_id += 1;
        let listener_id = self.next_listener_id;
        channel.listeners.insert(listener_id, sink.clone());

        let symbol = channel.symbol.clone();
        let effects = self.subscriptions.add(&key, &symbol, feed);
        self.apply_subscription_effects(effects);

        if let Some(status) = self.channel_status(&key) {
            if let Some(ch) = self.channels.get_mut(&key) {
                ch.status = Some(status);
            }
            let _ = sink.push(LiveRecord::Status { status });
            if self.subscriptions.status(&key) != FeedMembershipStatus::Rejected
                && let Some(latest) = self.channels.get(&key).and_then(|c| c.latest.clone())
            {
                let _ = sink.push(LiveRecord::Ohlc { update: latest });
            }
        }

        match self.market_session {
            MarketSession::Unknown => {
                self.refresh_market_clock();
            }
            MarketSession::Open(_) => {
                if self.socket.is_none() && self.reconnect_abort.is_none() {
                    self.open_socket(false);
                }
            }
            MarketSession::MarketClosed | MarketSession::ClockError => {}
        }

        let cmd_tx = self.cmd_tx.clone();
        let key_for_drop = key;
        Ok(LiveSubscriptionGuard::new(move || {
            let cmd = HubCommand::Unsubscribe {
                channel_key: key_for_drop,
                listener_id,
            };
            match cmd_tx.try_send(cmd) {
                Ok(()) => {}
                Err(mpsc::error::TrySendError::Full(cmd)) => {
                    tokio::spawn(async move {
                        let _ = cmd_tx.send(cmd).await;
                    });
                }
                Err(mpsc::error::TrySendError::Closed(_)) => {}
            }
        }))
    }

    fn handle_unsubscribe(&mut self, channel_key: &str, listener_id: u64) {
        let Some(channel) = self.channels.get_mut(channel_key) else {
            return;
        };
        channel.listeners.remove(&listener_id);
        if channel.listeners.is_empty() {
            self.logical_idle_seq += 1;
            let idle_seq = self.logical_idle_seq;
            self.subscriptions.idle(channel_key, idle_seq);

            if let Some(abort) = channel.teardown_abort.take() {
                abort.abort();
            }
            channel.teardown_gen += 1;
            let teardown_gen = channel.teardown_gen;
            let key_owned = channel_key.to_string();
            let timer_tx = self.timer_events_tx.clone();
            let grace = self.teardown_grace;
            let handle = tokio::spawn(async move {
                tokio::time::sleep(grace).await;
                let _ = timer_tx
                    .send(TimerEvent::TeardownGrace {
                        channel_key: key_owned,
                        teardown_gen,
                    })
                    .await;
            });
            channel.teardown_abort = Some(handle.abort_handle());
        }
    }

    fn handle_update_config(
        &mut self,
        next_config: Option<AlpacaRuntimeConfig>,
        config_generation: Option<u64>,
        socket_events_rx: &mut mpsc::Receiver<(u64, SocketEvent)>,
    ) -> u64 {
        if let Some(gen_id) = config_generation {
            if gen_id < self.config_generation {
                return self.config_generation;
            }
            self.config_generation = gen_id;
        }

        self.config = next_config;
        self.cancel_clock_work();
        self.clock.clear_cache();
        self.market_session = MarketSession::Unknown;
        self.close_socket_without_reconnect();
        self.failed_attempts = 0;

        // Discard any already-queued frames from the closed pre-change socket so they cannot
        // contaminate post-change replay or aggregation state.
        while socket_events_rx.try_recv().is_ok() {}

        for channel in self.channels.values_mut() {
            channel.aggregator.reset();
            channel.latest = None;
        }

        if self.config.is_none() {
            self.set_hub_status(ConnectionStatus::Stale);
        } else if !self.channels.is_empty() {
            self.set_hub_status(ConnectionStatus::Reconnecting);
            self.refresh_market_clock();
        } else {
            self.hub_status = None;
        }

        self.config_generation
    }

    fn refresh_market_clock(&mut self) {
        if self.clock_check_in_flight || self.channels.is_empty() {
            return;
        }
        let Some(config) = self.config.clone() else {
            return;
        };

        if let Some(abort) = self.clock_timer_abort.take() {
            abort.abort();
        }
        self.clock_gen += 1;
        let clock_gen = self.clock_gen;
        self.clock_check_in_flight = true;

        let clock = Arc::clone(&self.clock);
        let clock_tx = self.clock_events_tx.clone();
        let handle = tokio::spawn(async move {
            let result = clock.get_clock(&config).await;
            let _ = clock_tx.send((clock_gen, result)).await;
        });
        self.clock_fetch_abort = Some(handle.abort_handle());
    }

    fn handle_clock_result(
        &mut self,
        clock_gen: u64,
        result: Result<AlpacaClockSnapshot, AlpacaApiError>,
    ) {
        if clock_gen != self.clock_gen {
            return;
        }
        self.clock_check_in_flight = false;
        self.clock_fetch_abort = None;
        if self.channels.is_empty() {
            return;
        }
        let Some(config) = self.config.as_ref() else {
            return;
        };

        match result {
            Ok(snapshot) => {
                let next_status = resolve_alpaca_market_status(snapshot.is_open, config.feed);
                let next_transition_ms = if snapshot.is_open {
                    snapshot.next_close_ms
                } else {
                    snapshot.next_open_ms
                };
                let delay_ms = next_transition_ms - (self.now_ms)();
                if delay_ms > 0 && delay_ms <= MAX_CLOCK_TIMEOUT_MS {
                    let timer_tx = self.timer_events_tx.clone();
                    let delay = Duration::from_millis(delay_ms as u64);
                    let handle = tokio::spawn(async move {
                        tokio::time::sleep(delay).await;
                        let _ = timer_tx
                            .send(TimerEvent::ClockTransition { clock_gen })
                            .await;
                    });
                    self.clock_timer_abort = Some(handle.abort_handle());
                }

                if next_status == ConnectionStatus::MarketClosed {
                    self.market_session = MarketSession::MarketClosed;
                    self.failed_attempts = 0;
                    self.close_socket_without_reconnect();
                    self.set_hub_status(ConnectionStatus::MarketClosed);
                } else {
                    self.market_session = MarketSession::Open(next_status);
                    if self.authenticated && self.socket.is_some() {
                        self.set_hub_status(next_status);
                    } else {
                        self.set_hub_status(ConnectionStatus::Reconnecting);
                        if self.socket.is_none() && self.reconnect_abort.is_none() {
                            self.open_socket(false);
                        }
                    }
                }
            }
            Err(_) => {
                self.market_session = MarketSession::ClockError;
                self.close_socket_without_reconnect();
                self.set_hub_status(ConnectionStatus::Stale);
            }
        }
    }

    fn handle_invalidate_channel(
        &mut self,
        raw_instrument: &str,
        timeframe: Timeframe,
        invalidation_gen: u64,
    ) -> u64 {
        let id = parse_instrument_id(raw_instrument)
            .map(|p| p.id)
            .unwrap_or_else(|| raw_instrument.to_string());
        let key = format!("{id}|{}", timeframe.as_str());
        if let Some(channel) = self.channels.get_mut(&key) {
            if invalidation_gen == 0 || invalidation_gen >= channel.invalidation_gen {
                if invalidation_gen > channel.invalidation_gen {
                    channel.invalidation_gen = invalidation_gen;
                }
                channel.aggregator.reset();
                channel.latest = None;
            }
            return channel.invalidation_gen;
        }
        invalidation_gen
    }

    fn handle_socket_event(&mut self, generation: u64, event: SocketEvent) {
        let Some(active) = self.socket.as_ref() else {
            return;
        };
        if active.generation != generation {
            return;
        }

        match event {
            SocketEvent::Open => {
                let Some(config) = self.config.as_ref() else {
                    self.close_socket_without_reconnect();
                    self.set_hub_status(ConnectionStatus::Stale);
                    return;
                };
                let auth_msg = build_auth_message(&config.key_id, &config.secret_key);
                if active.handle.try_send(auth_msg).is_err() {
                    let is_reconnect = active.is_reconnect;
                    self.close_socket_without_reconnect();
                    if is_reconnect {
                        self.failed_attempts += 1;
                    }
                    self.schedule_reconnect();
                }
            }
            SocketEvent::Closed => {
                let is_reconnect = active.is_reconnect;
                self.close_socket_without_reconnect();
                for channel in self.channels.values_mut() {
                    channel.aggregator.reset();
                    channel.latest = None;
                }
                if !self.subscription_progress && is_reconnect {
                    self.failed_attempts += 1;
                }
                self.schedule_reconnect();
            }
            SocketEvent::Message(raw) => {
                self.handle_socket_message(generation, &raw);
            }
        }
    }

    fn handle_socket_message(&mut self, generation: u64, raw: &str) {
        let parsed = parse_alpaca_ws_messages(raw);

        for control in &parsed.controls {
            match control {
                AlpacaWsControlMessage::Authenticated => {
                    self.authenticated = true;
                    let effects = self.subscriptions.start();
                    self.apply_subscription_effects(effects);
                }
                AlpacaWsControlMessage::Error { code, .. } if is_fatal_session_error(*code) => {
                    self.close_socket_without_reconnect();
                    self.set_hub_status(ConnectionStatus::Stale);
                    return;
                }
                _ => {}
            }
        }

        let effects = self.subscriptions.receive(&parsed.controls);
        self.apply_subscription_effects(effects);

        // If socket closed/changed while processing controls, do not publish bars from this frame.
        if self.socket.as_ref().map(|s| s.generation) != Some(generation) {
            return;
        }

        if parsed.bars.is_empty() {
            return;
        }

        let channel_keys: Vec<String> = self.channels.keys().cloned().collect();
        for key in channel_keys {
            if self.subscriptions.status(&key) == FeedMembershipStatus::Rejected {
                continue;
            }
            let Some(channel) = self.channels.get_mut(&key) else {
                continue;
            };
            let mut emitted = Vec::new();
            for bar in &parsed.bars {
                if bar.symbol != channel.symbol {
                    continue;
                }
                if let Some(update) = channel.aggregator.apply(bar) {
                    channel.latest = Some(update.clone());
                    emitted.push(update);
                }
            }
            if !emitted.is_empty() {
                for update in emitted {
                    for sink in channel.listeners.values() {
                        let _ = sink.push(LiveRecord::Ohlc {
                            update: update.clone(),
                        });
                    }
                }
            }
        }
    }

    fn handle_timer_event(&mut self, event: TimerEvent) {
        match event {
            TimerEvent::AckDeadline {
                socket_gen,
                request_id,
            } => {
                if self.socket.as_ref().map(|s| s.generation) != Some(socket_gen) {
                    return;
                }
                let effects = self.subscriptions.on_deadline(request_id);
                self.apply_subscription_effects(effects);
            }
            TimerEvent::Reconnect { reconnect_gen } => {
                if self.reconnect_gen != reconnect_gen {
                    return;
                }
                self.reconnect_abort = None;
                self.open_socket(true);
            }
            TimerEvent::TeardownGrace {
                channel_key,
                teardown_gen,
            } => {
                let should_cleanup = self
                    .channels
                    .get(&channel_key)
                    .is_some_and(|ch| ch.teardown_gen == teardown_gen && ch.listeners.is_empty());
                if !should_cleanup {
                    return;
                }
                if let Some(mut channel) = self.channels.remove(&channel_key) {
                    channel.teardown_abort = None;
                    channel.latest = None;
                    channel.aggregator.reset();
                }

                let effects = self.subscriptions.remove(&channel_key);
                self.apply_subscription_effects(effects);

                if self.channels.is_empty() {
                    self.cancel_clock_work();
                    self.failed_attempts = 0;
                    self.market_session = MarketSession::Unknown;
                    self.hub_status = None;
                    self.close_socket_without_reconnect();
                }
            }
            TimerEvent::ClockTransition { clock_gen } => {
                if clock_gen != self.clock_gen {
                    return;
                }
                self.clock_timer_abort = None;
                self.refresh_market_clock();
            }
        }
    }

    fn apply_subscription_effects(&mut self, effects: SubscriptionEffects) {
        if effects.cancel_deadline
            && let Some(abort) = self.ack_deadline_abort.take()
        {
            abort.abort();
        }

        for evicted_key in effects.evicted_channels {
            if let Some(mut ch) = self.channels.remove(&evicted_key) {
                if let Some(abort) = ch.teardown_abort.take() {
                    abort.abort();
                }
                ch.aggregator.reset();
            }
        }

        if effects.failed {
            self.failed_attempts += 1;
            self.close_socket_without_reconnect();
            self.schedule_reconnect();
            return;
        }

        if effects.progress {
            self.subscription_progress = true;
            self.failed_attempts = 0;
            if let MarketSession::Open(status) = self.market_session {
                self.set_hub_status(status);
            }
        } else if effects.changed {
            self.publish_statuses();
        }

        if let Some((request_id, request)) = effects.send {
            self.send_feed_request(request_id, request);
        }
    }

    fn send_feed_request(&mut self, request_id: u64, request: AlpacaFeedRequest) {
        let Some(active) = self.socket.as_ref() else {
            return;
        };
        if !self.authenticated {
            return;
        }
        let socket_gen = active.generation;

        if let Some(abort) = self.ack_deadline_abort.take() {
            abort.abort();
        }
        let timer_tx = self.timer_events_tx.clone();
        let deadline_handle = tokio::spawn(async move {
            tokio::time::sleep(ACKNOWLEDGEMENT_TIMEOUT).await;
            let _ = timer_tx
                .send(TimerEvent::AckDeadline {
                    socket_gen,
                    request_id,
                })
                .await;
        });
        self.ack_deadline_abort = Some(deadline_handle.abort_handle());

        let payload = match request.feed {
            AlpacaSubscriptionFeed::Intraday => {
                build_intraday_subscription_message(request.action.as_str(), &request.symbol)
            }
            AlpacaSubscriptionFeed::Daily => {
                build_daily_subscription_message(request.action.as_str(), &request.symbol)
            }
        };

        if active.handle.try_send(payload).is_err() {
            let effects = self.subscriptions.on_send_failed(request_id);
            self.apply_subscription_effects(effects);
        }
    }

    fn channel_status(&self, channel_key: &str) -> Option<ConnectionStatus> {
        if self.config.is_none() {
            return Some(ConnectionStatus::Stale);
        }
        if self.hub_status == Some(ConnectionStatus::MarketClosed)
            || self.market_session == MarketSession::ClockError
        {
            return self.hub_status;
        }
        match self.subscriptions.status(channel_key) {
            FeedMembershipStatus::Rejected => Some(ConnectionStatus::Stale),
            FeedMembershipStatus::Ready => self.hub_status,
            FeedMembershipStatus::Waiting => self.hub_status.map(|hs| {
                if self.failed_attempts >= 3 || hs == ConnectionStatus::Stale {
                    ConnectionStatus::Stale
                } else {
                    ConnectionStatus::Reconnecting
                }
            }),
        }
    }

    fn publish_statuses(&mut self) {
        let keys: Vec<String> = self.channels.keys().cloned().collect();
        for key in keys {
            let next = self.channel_status(&key);
            if let Some(next_status) = next
                && let Some(channel) = self.channels.get_mut(&key)
                && channel.status != Some(next_status)
            {
                channel.status = Some(next_status);
                for sink in channel.listeners.values() {
                    let _ = sink.push(LiveRecord::Status {
                        status: next_status,
                    });
                }
            }
        }
    }

    fn set_hub_status(&mut self, next: ConnectionStatus) {
        self.hub_status = Some(next);
        self.publish_statuses();
    }

    fn close_socket_without_reconnect(&mut self) {
        if let Some(abort) = self.reconnect_abort.take() {
            abort.abort();
        }
        self.reconnect_gen += 1;

        if let Some(abort) = self.ack_deadline_abort.take() {
            abort.abort();
        }

        self.authenticated = false;
        let _ = self.subscriptions.stop();

        if let Some(mut active) = self.socket.take() {
            active.handle.close();
        }
    }

    fn schedule_reconnect(&mut self) {
        if self.channels.is_empty()
            || self.config.is_none()
            || !matches!(self.market_session, MarketSession::Open(_))
        {
            return;
        }
        let next_status = if self.failed_attempts >= 3 {
            ConnectionStatus::Stale
        } else {
            ConnectionStatus::Reconnecting
        };
        self.set_hub_status(next_status);

        if let Some(abort) = self.reconnect_abort.take() {
            abort.abort();
        }
        self.reconnect_gen += 1;
        let reconnect_gen = self.reconnect_gen;
        let delay = backoff_duration(self.failed_attempts);
        let timer_tx = self.timer_events_tx.clone();
        let handle = tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            let _ = timer_tx.send(TimerEvent::Reconnect { reconnect_gen }).await;
        });
        self.reconnect_abort = Some(handle.abort_handle());
    }

    fn open_socket(&mut self, is_reconnect: bool) {
        if self.channels.is_empty() || !matches!(self.market_session, MarketSession::Open(_)) {
            return;
        }
        let Some(config) = self.config.as_ref() else {
            return;
        };
        let ws_url = get_alpaca_ws_url(config.feed, self.ws_base_url_override.as_deref());

        self.next_socket_gen += 1;
        let generation = self.next_socket_gen;
        self.authenticated = false;
        self.subscription_progress = false;
        let _ = self.subscriptions.stop();

        match self
            .transport
            .connect(ws_url, generation, self.socket_events_tx.clone())
        {
            Ok(handle) => {
                self.socket = Some(ActiveSocket {
                    generation,
                    is_reconnect,
                    handle,
                });
            }
            Err(_) => {
                if is_reconnect {
                    self.failed_attempts += 1;
                }
                self.schedule_reconnect();
            }
        }
    }
}
