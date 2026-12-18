use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use crate::ipc::IpcError;
use crate::live::source::AttachFuture;
use crate::live::{
    ConnectionStatus, LiveOhlcUpdate, LiveRecord, LiveRecordSink, LiveSource,
    LiveSubscriptionGuard, LiveVolumeMode,
};
use crate::market::{Timeframe, parse_instrument_id};

use super::kraken_ws::{
    DEFAULT_KRAKEN_WS_URL, KrakenWsOhlcUpdate, KrakenWsServerMessage, KrakenWsSubscribeRejection,
    build_subscribe_message, build_unsubscribe_message, parse_kraken_ws_message,
};

pub const DEFAULT_IDLE_GRACE_PERIOD: Duration = Duration::from_secs(5);
const COMMAND_CHANNEL_CAPACITY: usize = 256;
const WS_EVENT_CHANNEL_CAPACITY: usize = 256;
const STALE_FAILURE_THRESHOLD: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsIncoming {
    Text(String),
    Closed,
}

/// Active WebSocket connection owned by the single-owner Kraken live task.
///
/// Dropping `send_tx` signals the underlying transport to close cleanly.
pub struct KrakenWsConnection {
    pub send_tx: mpsc::Sender<String>,
    pub recv_rx: mpsc::Receiver<WsIncoming>,
}

pub type ConnectFuture = Pin<Box<dyn Future<Output = Result<KrakenWsConnection, String>> + Send>>;

/// Transport seam for opening a Kraken WebSocket v2 connection.
pub trait KrakenWsConnector: Send + Sync {
    fn connect(&self, url: String) -> ConnectFuture;
}

/// Real WebSocket connector backed by `tokio-tungstenite` + rustls.
#[derive(Debug, Default)]
pub struct TokioTungsteniteConnector;

impl KrakenWsConnector for TokioTungsteniteConnector {
    fn connect(&self, url: String) -> ConnectFuture {
        Box::pin(async move {
            let (ws_stream, _response) = tokio_tungstenite::connect_async(&url)
                .await
                .map_err(|err| format!("Kraken WebSocket connect failed: {err}"))?;

            let (mut ws_sink, mut ws_source) = ws_stream.split();
            let (send_tx, mut send_rx) = mpsc::channel::<String>(64);
            let (incoming_tx, recv_rx) = mpsc::channel::<WsIncoming>(WS_EVENT_CHANNEL_CAPACITY);
            let (pong_tx, mut pong_rx) = mpsc::channel::<Vec<u8>>(16);

            let writer_task = tokio::spawn(async move {
                loop {
                    tokio::select! {
                        maybe_text = send_rx.recv() => {
                            match maybe_text {
                                Some(text) => {
                                    if ws_sink.send(Message::Text(text.into())).await.is_err() {
                                        break;
                                    }
                                }
                                None => {
                                    let _ = ws_sink
                                        .send(Message::Close(Some(CloseFrame {
                                            code: CloseCode::Normal,
                                            reason: "No live subscribers".into(),
                                        })))
                                        .await;
                                    break;
                                }
                            }
                        }
                        maybe_pong = pong_rx.recv() => {
                            if let Some(payload) = maybe_pong
                                && ws_sink.send(Message::Pong(payload.into())).await.is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            });

            tokio::spawn(async move {
                while let Some(frame_result) = ws_source.next().await {
                    match frame_result {
                        Ok(Message::Text(text)) => {
                            if incoming_tx
                                .send(WsIncoming::Text(text.to_string()))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        Ok(Message::Ping(payload)) => {
                            let _ = pong_tx.try_send(payload.to_vec());
                        }
                        Ok(Message::Close(_)) | Err(_) => {
                            break;
                        }
                        Ok(Message::Binary(_) | Message::Pong(_) | Message::Frame(_)) => {}
                    }
                }
                let _ = incoming_tx.send(WsIncoming::Closed).await;
                writer_task.abort();
            });

            Ok(KrakenWsConnection { send_tx, recv_rx })
        })
    }
}

type ChannelKey = (String, u32);

struct SubscriberEntry {
    instrument: String,
    timeframe: Timeframe,
    sink: LiveRecordSink,
}

struct ChannelState {
    pair: String,
    interval_minutes: u32,
    subscribers: BTreeMap<u64, SubscriberEntry>,
    rejected: bool,
    request_id: Option<u64>,
    latest: Option<KrakenWsOhlcUpdate>,
    grace_deadline: Option<Instant>,
}

impl ChannelState {
    fn new(pair: String, interval_minutes: u32) -> Self {
        Self {
            pair,
            interval_minutes,
            subscribers: BTreeMap::new(),
            rejected: false,
            request_id: None,
            latest: None,
            grace_deadline: None,
        }
    }
}

enum HubCommand {
    Attach {
        subscriber_id: u64,
        instrument: String,
        pair: String,
        timeframe: Timeframe,
        interval_minutes: u32,
        sink: LiveRecordSink,
        ack_tx: oneshot::Sender<()>,
    },
    Detach {
        key: ChannelKey,
        subscriber_id: u64,
    },
    Shutdown,
}

enum WsEvent {
    Connected {
        generation: u64,
        connection: KrakenWsConnection,
    },
    ConnectFailed {
        generation: u64,
        is_reconnect: bool,
    },
    Text {
        generation: u64,
        payload: String,
    },
    Closed {
        generation: u64,
    },
}

enum SocketState {
    Idle,
    Connecting {
        generation: u64,
        connect_task: JoinHandle<()>,
    },
    Open {
        generation: u64,
        send_tx: mpsc::Sender<String>,
        reader_task: JoinHandle<()>,
    },
}

struct KrakenLiveActor {
    ws_url: String,
    connector: Arc<dyn KrakenWsConnector>,
    grace_period: Duration,
    channels: BTreeMap<ChannelKey, ChannelState>,
    socket_generation: u64,
    socket_state: SocketState,
    status: ConnectionStatus,
    failed_attempts: u32,
    reconnect_deadline: Option<Instant>,
    next_request_id: u64,
    ws_event_tx: mpsc::Sender<WsEvent>,
    ws_event_rx: mpsc::Receiver<WsEvent>,
}

impl KrakenLiveActor {
    fn new(ws_url: String, connector: Arc<dyn KrakenWsConnector>, grace_period: Duration) -> Self {
        let (ws_event_tx, ws_event_rx) = mpsc::channel(WS_EVENT_CHANNEL_CAPACITY);
        Self {
            ws_url,
            connector,
            grace_period,
            channels: BTreeMap::new(),
            socket_generation: 0,
            socket_state: SocketState::Idle,
            status: ConnectionStatus::Reconnecting,
            failed_attempts: 0,
            reconnect_deadline: None,
            next_request_id: 0,
            ws_event_tx,
            ws_event_rx,
        }
    }

    async fn run(mut self, mut cmd_rx: mpsc::Receiver<HubCommand>) {
        loop {
            let next_deadline = self.next_deadline();
            match next_deadline {
                Some(deadline) => {
                    tokio::select! {
                        biased;
                        maybe_cmd = cmd_rx.recv() => {
                            match maybe_cmd {
                                Some(HubCommand::Shutdown) | None => break,
                                Some(cmd) => self.handle_command(cmd),
                            }
                        }
                        maybe_event = self.ws_event_rx.recv() => {
                            if let Some(event) = maybe_event {
                                self.handle_ws_event(event);
                            }
                        }
                        () = tokio::time::sleep_until(deadline) => {
                            self.handle_deadlines(Instant::now());
                        }
                    }
                }
                None => {
                    tokio::select! {
                        biased;
                        maybe_cmd = cmd_rx.recv() => {
                            match maybe_cmd {
                                Some(HubCommand::Shutdown) | None => break,
                                Some(cmd) => self.handle_command(cmd),
                            }
                        }
                        maybe_event = self.ws_event_rx.recv() => {
                            if let Some(event) = maybe_event {
                                self.handle_ws_event(event);
                            }
                        }
                    }
                }
            }
        }

        self.close_socket_and_reset();
    }

    fn next_deadline(&self) -> Option<Instant> {
        let mut earliest = self.reconnect_deadline;
        for channel in self.channels.values() {
            if let Some(grace) = channel.grace_deadline {
                earliest = Some(match earliest {
                    Some(current) => current.min(grace),
                    None => grace,
                });
            }
        }
        earliest
    }

    fn handle_command(&mut self, cmd: HubCommand) {
        match cmd {
            HubCommand::Attach {
                subscriber_id,
                instrument,
                pair,
                timeframe,
                interval_minutes,
                sink,
                ack_tx,
            } => {
                let key = (pair.clone(), interval_minutes);
                let is_new_channel = !self.channels.contains_key(&key);
                if is_new_channel {
                    let mut channel = ChannelState::new(pair, interval_minutes);
                    self.send_subscribe(&mut channel);
                    self.channels.insert(key.clone(), channel);
                }

                let initial_status;
                let replay_update;
                if let Some(channel) = self.channels.get_mut(&key) {
                    channel.grace_deadline = None;
                    channel.subscribers.insert(
                        subscriber_id,
                        SubscriberEntry {
                            instrument: instrument.clone(),
                            timeframe,
                            sink: sink.clone(),
                        },
                    );
                    initial_status = if channel.rejected {
                        ConnectionStatus::Stale
                    } else {
                        self.status
                    };
                    replay_update = if channel.rejected {
                        None
                    } else {
                        channel
                            .latest
                            .as_ref()
                            .map(|u| to_live_ohlc_update(u, &instrument, timeframe))
                    };
                } else {
                    initial_status = self.status;
                    replay_update = None;
                }

                // Preserve strict initial-status -> replay -> future-updates ordering.
                let _ = sink.push(LiveRecord::Status {
                    status: initial_status,
                });
                if let Some(update) = replay_update {
                    let _ = sink.push(LiveRecord::Ohlc { update });
                }

                if matches!(self.socket_state, SocketState::Idle)
                    && self.reconnect_deadline.is_none()
                {
                    self.open_socket(false);
                }

                let _ = ack_tx.send(());
            }
            HubCommand::Detach { key, subscriber_id } => {
                if let Some(channel) = self.channels.get_mut(&key) {
                    channel.subscribers.remove(&subscriber_id);
                    if channel.subscribers.is_empty() && channel.grace_deadline.is_none() {
                        channel.grace_deadline = Some(Instant::now() + self.grace_period);
                    }
                }
            }
            HubCommand::Shutdown => {}
        }
    }

    fn handle_ws_event(&mut self, event: WsEvent) {
        match event {
            WsEvent::Connected {
                generation,
                connection,
            } => {
                if !matches!(self.socket_state, SocketState::Connecting { generation: g, .. } if g == generation)
                {
                    return;
                }
                if self.channels.is_empty() {
                    self.close_socket_and_reset();
                    return;
                }

                let KrakenWsConnection {
                    send_tx,
                    mut recv_rx,
                } = connection;
                let event_tx = self.ws_event_tx.clone();
                let reader_task = tokio::spawn(async move {
                    while let Some(msg) = recv_rx.recv().await {
                        match msg {
                            WsIncoming::Text(payload) => {
                                if event_tx
                                    .send(WsEvent::Text {
                                        generation,
                                        payload,
                                    })
                                    .await
                                    .is_err()
                                {
                                    return;
                                }
                            }
                            WsIncoming::Closed => break,
                        }
                    }
                    let _ = event_tx.send(WsEvent::Closed { generation }).await;
                });

                self.socket_state = SocketState::Open {
                    generation,
                    send_tx,
                    reader_task,
                };
                self.failed_attempts = 0;

                // Re-subscribe all non-rejected channels on open.
                let keys: Vec<ChannelKey> = self.channels.keys().cloned().collect();
                for key in keys {
                    if let Some(mut channel) = self.channels.remove(&key) {
                        self.send_subscribe(&mut channel);
                        self.channels.insert(key, channel);
                    }
                }

                self.set_status(ConnectionStatus::Live);
            }
            WsEvent::ConnectFailed {
                generation,
                is_reconnect,
            } => {
                if !matches!(self.socket_state, SocketState::Connecting { generation: g, .. } if g == generation)
                {
                    return;
                }
                self.socket_state = SocketState::Idle;
                for channel in self.channels.values_mut() {
                    channel.request_id = None;
                    // Clear pre-disconnect replay so a fresh post-repair subscriber never
                    // receives stale pre-outage OHLC on top of a repaired historical baseline.
                    channel.latest = None;
                }
                if is_reconnect {
                    self.failed_attempts = self.failed_attempts.saturating_add(1);
                }
                self.schedule_reconnect();
            }
            WsEvent::Text {
                generation,
                payload,
            } => {
                if !matches!(self.socket_state, SocketState::Open { generation: g, .. } if g == generation)
                {
                    return;
                }
                self.handle_text_message(&payload);
            }
            WsEvent::Closed { generation } => {
                if !matches!(self.socket_state, SocketState::Open { generation: g, .. } if g == generation)
                {
                    return;
                }
                if let SocketState::Open { reader_task, .. } =
                    std::mem::replace(&mut self.socket_state, SocketState::Idle)
                {
                    reader_task.abort();
                }
                for channel in self.channels.values_mut() {
                    channel.request_id = None;
                    // Clear pre-disconnect replay so a fresh post-repair subscriber never
                    // receives stale pre-outage OHLC on top of a repaired historical baseline.
                    channel.latest = None;
                }
                // Socket had opened before closing, so failed_attempts was reset on open
                // and is not incremented here.
                self.schedule_reconnect();
            }
        }
    }

    fn handle_text_message(&mut self, payload: &str) {
        match parse_kraken_ws_message(payload) {
            KrakenWsServerMessage::SubscribeRejected(rejection) => {
                let matched_key = match rejection {
                    KrakenWsSubscribeRejection::ByRequestId(Some(req_id)) => self
                        .channels
                        .iter()
                        .find(|(_, ch)| ch.request_id == Some(req_id))
                        .map(|(k, _)| k.clone()),
                    KrakenWsSubscribeRejection::ByRequestId(None)
                    | KrakenWsSubscribeRejection::Unmatched => None,
                    KrakenWsSubscribeRejection::ByChannel {
                        pair,
                        interval_minutes,
                    } => {
                        let key = (pair, interval_minutes);
                        if self.channels.contains_key(&key) {
                            Some(key)
                        } else {
                            None
                        }
                    }
                };

                if let Some(key) = matched_key
                    && let Some(channel) = self.channels.get_mut(&key)
                    && !channel.rejected
                {
                    channel.rejected = true;
                    for sub in channel.subscribers.values() {
                        let _ = sub.sink.push(LiveRecord::Status {
                            status: ConnectionStatus::Stale,
                        });
                    }
                }
            }
            KrakenWsServerMessage::Ohlc(updates) => {
                for channel in self.channels.values_mut() {
                    if channel.rejected {
                        continue;
                    }
                    let mut matching = Vec::new();
                    for update in &updates {
                        if update.pair == channel.pair
                            && update.interval_minutes == channel.interval_minutes
                        {
                            let should_update_latest = match &channel.latest {
                                None => true,
                                Some(latest) => update.open_time >= latest.open_time,
                            };
                            if should_update_latest {
                                channel.latest = Some(update.clone());
                            }
                            matching.push(update);
                        }
                    }

                    if !matching.is_empty() {
                        for sub in channel.subscribers.values() {
                            for update in &matching {
                                let _ = sub.sink.push(LiveRecord::Ohlc {
                                    update: to_live_ohlc_update(
                                        update,
                                        &sub.instrument,
                                        sub.timeframe,
                                    ),
                                });
                            }
                        }
                    }
                }
            }
            KrakenWsServerMessage::Ignored => {}
        }
    }

    fn handle_deadlines(&mut self, now: Instant) {
        let expired_keys: Vec<ChannelKey> = self
            .channels
            .iter()
            .filter_map(|(key, ch)| {
                if ch.subscribers.is_empty() && ch.grace_deadline.is_some_and(|d| d <= now) {
                    Some(key.clone())
                } else {
                    None
                }
            })
            .collect();

        for key in expired_keys {
            if let Some(channel) = self.channels.remove(&key) {
                self.send_unsubscribe(&channel);
            }
        }

        if self.channels.is_empty() {
            self.close_socket_and_reset();
            return;
        }

        if self.reconnect_deadline.is_some_and(|d| d <= now) {
            self.reconnect_deadline = None;
            if matches!(self.socket_state, SocketState::Idle) {
                self.open_socket(true);
            }
        }
    }

    fn set_status(&mut self, next: ConnectionStatus) {
        if self.status == next {
            return;
        }
        self.status = next;
        for channel in self.channels.values() {
            if !channel.rejected {
                for sub in channel.subscribers.values() {
                    let _ = sub.sink.push(LiveRecord::Status { status: next });
                }
            }
        }
    }

    fn schedule_reconnect(&mut self) {
        if self.channels.is_empty() {
            return;
        }
        let next_status = if self.failed_attempts >= STALE_FAILURE_THRESHOLD {
            ConnectionStatus::Stale
        } else {
            ConnectionStatus::Reconnecting
        };
        self.set_status(next_status);
        let delay = reconnect_delay(self.failed_attempts);
        self.reconnect_deadline = Some(Instant::now() + delay);
    }

    fn open_socket(&mut self, is_reconnect: bool) {
        self.socket_generation = self.socket_generation.saturating_add(1);
        let generation = self.socket_generation;
        let url = self.ws_url.clone();
        let connector = Arc::clone(&self.connector);
        let event_tx = self.ws_event_tx.clone();

        let connect_task = tokio::spawn(async move {
            match connector.connect(url).await {
                Ok(connection) => {
                    let _ = event_tx
                        .send(WsEvent::Connected {
                            generation,
                            connection,
                        })
                        .await;
                }
                Err(_) => {
                    let _ = event_tx
                        .send(WsEvent::ConnectFailed {
                            generation,
                            is_reconnect,
                        })
                        .await;
                }
            }
        });

        self.socket_state = SocketState::Connecting {
            generation,
            connect_task,
        };
    }

    fn send_subscribe(&mut self, channel: &mut ChannelState) {
        if channel.rejected {
            return;
        }
        let SocketState::Open { send_tx, .. } = &self.socket_state else {
            return;
        };
        self.next_request_id = self.next_request_id.saturating_add(1);
        let req_id = self.next_request_id;
        channel.request_id = Some(req_id);
        let msg = build_subscribe_message(req_id, &channel.pair, channel.interval_minutes);
        let _ = send_tx.try_send(msg);
    }

    fn send_unsubscribe(&self, channel: &ChannelState) {
        if channel.rejected {
            return;
        }
        let SocketState::Open { send_tx, .. } = &self.socket_state else {
            return;
        };
        let msg = build_unsubscribe_message(&channel.pair, channel.interval_minutes);
        let _ = send_tx.try_send(msg);
    }

    fn close_socket_and_reset(&mut self) {
        self.reconnect_deadline = None;
        self.failed_attempts = 0;
        self.socket_generation = self.socket_generation.saturating_add(1);
        match std::mem::replace(&mut self.socket_state, SocketState::Idle) {
            SocketState::Idle => {}
            SocketState::Connecting { connect_task, .. } => {
                connect_task.abort();
            }
            SocketState::Open {
                send_tx,
                reader_task,
                ..
            } => {
                drop(send_tx);
                reader_task.abort();
            }
        }
        self.status = ConnectionStatus::Reconnecting;
    }
}

fn reconnect_delay(failed_attempts: u32) -> Duration {
    let shift = failed_attempts.min(5);
    let ms = 1_000u64.saturating_mul(1u64 << shift).min(30_000);
    Duration::from_millis(ms)
}

fn to_live_ohlc_update(
    update: &KrakenWsOhlcUpdate,
    instrument: &str,
    timeframe: Timeframe,
) -> LiveOhlcUpdate {
    LiveOhlcUpdate {
        instrument: instrument.to_string(),
        timeframe,
        volume_mode: if matches!(timeframe, Timeframe::W1 | Timeframe::M1) {
            LiveVolumeMode::Daily
        } else {
            LiveVolumeMode::Total
        },
        open_time: update.open_time,
        open: update.open,
        high: update.high,
        low: update.low,
        close: update.close,
        volume: update.volume,
        partial_volume: None,
    }
}

/// Single-owner Kraken WebSocket v2 live hub implementing `LiveSource`.
///
/// Construction opens no upstream connection and spawns no background task.
/// The single-owner actor task starts lazily on the first Kraken attachment.
pub struct KrakenLiveHub {
    ws_url: String,
    connector: Arc<dyn KrakenWsConnector>,
    grace_period: Duration,
    next_subscriber_id: AtomicU64,
    actor_tx: Mutex<Option<mpsc::Sender<HubCommand>>>,
}

impl std::fmt::Debug for KrakenLiveHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KrakenLiveHub")
            .field("ws_url", &self.ws_url)
            .field("grace_period", &self.grace_period)
            .finish()
    }
}

impl KrakenLiveHub {
    pub fn new(ws_url: Option<String>) -> Self {
        Self::with_connector(
            ws_url,
            Arc::new(TokioTungsteniteConnector),
            DEFAULT_IDLE_GRACE_PERIOD,
        )
    }

    pub fn with_connector(
        ws_url: Option<String>,
        connector: Arc<dyn KrakenWsConnector>,
        grace_period: Duration,
    ) -> Self {
        let resolved_url = ws_url
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| DEFAULT_KRAKEN_WS_URL.to_string());
        Self {
            ws_url: resolved_url,
            connector,
            grace_period,
            next_subscriber_id: AtomicU64::new(1),
            actor_tx: Mutex::new(None),
        }
    }

    pub fn ws_url(&self) -> &str {
        &self.ws_url
    }

    pub fn shutdown(&self) {
        let tx = self
            .actor_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(tx) = tx {
            let _ = tx.try_send(HubCommand::Shutdown);
        }
    }

    fn ensure_actor(&self) -> mpsc::Sender<HubCommand> {
        let mut guard = self
            .actor_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(tx) = guard.as_ref()
            && !tx.is_closed()
        {
            return tx.clone();
        }

        let (cmd_tx, cmd_rx) = mpsc::channel(COMMAND_CHANNEL_CAPACITY);
        let actor = KrakenLiveActor::new(
            self.ws_url.clone(),
            Arc::clone(&self.connector),
            self.grace_period,
        );
        tokio::spawn(actor.run(cmd_rx));
        *guard = Some(cmd_tx.clone());
        cmd_tx
    }
}

impl LiveSource for KrakenLiveHub {
    fn attach<'a>(
        &'a self,
        instrument: &'a str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> AttachFuture<'a> {
        let parsed = parse_instrument_id(instrument);
        Box::pin(async move {
            let Some(parsed) = parsed else {
                let _ = sink.push(LiveRecord::Status {
                    status: ConnectionStatus::Stale,
                });
                return Ok(LiveSubscriptionGuard::noop());
            };

            if parsed.exchange != "KRAKEN" {
                let _ = sink.push(LiveRecord::Status {
                    status: ConnectionStatus::Stale,
                });
                return Ok(LiveSubscriptionGuard::noop());
            }

            let cmd_tx = self.ensure_actor();
            let subscriber_id = self.next_subscriber_id.fetch_add(1, Ordering::Relaxed);
            let interval_minutes = timeframe.kraken_interval_minutes();
            let key = (parsed.symbol.clone(), interval_minutes);
            let (ack_tx, ack_rx) = oneshot::channel();

            if cmd_tx
                .send(HubCommand::Attach {
                    subscriber_id,
                    instrument: parsed.id,
                    pair: parsed.symbol,
                    timeframe,
                    interval_minutes,
                    sink,
                    ack_tx,
                })
                .await
                .is_err()
            {
                return Err(IpcError::internal("Kraken live hub task is unavailable."));
            }

            let _ = ack_rx.await;

            let detach_tx = cmd_tx;
            let runtime_handle = tokio::runtime::Handle::current();
            Ok(LiveSubscriptionGuard::new(move || {
                let cmd = HubCommand::Detach { key, subscriber_id };
                if let Err(mpsc::error::TrySendError::Full(cmd)) = detach_tx.try_send(cmd) {
                    runtime_handle.spawn(async move {
                        let _ = detach_tx.send(cmd).await;
                    });
                }
            }))
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};

    use serde_json::{Value, json};

    use super::*;
    use crate::live::source::{LiveSinkTarget, PushResult};

    struct RecordingSink {
        records: Mutex<Vec<LiveRecord>>,
    }

    impl RecordingSink {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                records: Mutex::new(Vec::new()),
            })
        }

        fn as_sink(self: &Arc<Self>) -> LiveRecordSink {
            let target: Arc<dyn LiveSinkTarget> = Arc::clone(self) as Arc<dyn LiveSinkTarget>;
            LiveRecordSink::new(Arc::downgrade(&target))
        }

        fn drain(&self) -> Vec<LiveRecord> {
            std::mem::take(&mut *self.records.lock().unwrap())
        }

        fn snapshot(&self) -> Vec<LiveRecord> {
            self.records.lock().unwrap().clone()
        }
    }

    impl LiveSinkTarget for RecordingSink {
        fn push_record(&self, record: LiveRecord) -> PushResult {
            self.records.lock().unwrap().push(record);
            PushResult::Accepted
        }
    }

    struct FakeSocket {
        url: String,
        connect_tx: Mutex<Option<oneshot::Sender<Result<KrakenWsConnection, String>>>>,
        incoming_tx: Mutex<Option<mpsc::Sender<WsIncoming>>>,
        sent: Arc<Mutex<Vec<Value>>>,
        closed_by_hub: Arc<AtomicBool>,
    }

    impl FakeSocket {
        fn open(&self) {
            let tx = self
                .connect_tx
                .lock()
                .unwrap()
                .take()
                .expect("open() called twice");
            let (send_tx, mut send_rx) = mpsc::channel::<String>(64);
            let (incoming_tx, recv_rx) = mpsc::channel::<WsIncoming>(64);
            *self.incoming_tx.lock().unwrap() = Some(incoming_tx);

            let sent = Arc::clone(&self.sent);
            let closed_by_hub = Arc::clone(&self.closed_by_hub);
            tokio::spawn(async move {
                while let Some(raw) = send_rx.recv().await {
                    let parsed: Value = serde_json::from_str(&raw).unwrap();
                    sent.lock().unwrap().push(parsed);
                }
                closed_by_hub.store(true, AtomicOrdering::SeqCst);
            });

            let _ = tx.send(Ok(KrakenWsConnection { send_tx, recv_rx }));
        }

        fn fail_connect(&self) {
            let tx = self
                .connect_tx
                .lock()
                .unwrap()
                .take()
                .expect("fail_connect() called after settle");
            let _ = tx.send(Err("connect failed".to_string()));
        }

        async fn emit_text(&self, payload: String) {
            let tx = self
                .incoming_tx
                .lock()
                .unwrap()
                .clone()
                .expect("socket must be open to emit");
            tx.send(WsIncoming::Text(payload)).await.unwrap();
        }

        fn close(&self) {
            if let Some(tx) = self.connect_tx.lock().unwrap().take() {
                let _ = tx.send(Err("closed before open".to_string()));
                return;
            }
            if let Some(tx) = self.incoming_tx.lock().unwrap().take() {
                drop(tx);
            }
        }

        fn sent(&self) -> Vec<Value> {
            self.sent.lock().unwrap().clone()
        }

        fn is_closed_by_hub(&self) -> bool {
            self.closed_by_hub.load(AtomicOrdering::SeqCst)
        }
    }

    struct FakeWsConnector {
        sockets: Mutex<Vec<Arc<FakeSocket>>>,
        fail_first_attempts: AtomicU64,
        attempts: AtomicU64,
    }

    impl FakeWsConnector {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                sockets: Mutex::new(Vec::new()),
                fail_first_attempts: AtomicU64::new(0),
                attempts: AtomicU64::new(0),
            })
        }

        fn failing_first(n: u64) -> Arc<Self> {
            Arc::new(Self {
                sockets: Mutex::new(Vec::new()),
                fail_first_attempts: AtomicU64::new(n),
                attempts: AtomicU64::new(0),
            })
        }

        fn sockets(&self) -> Vec<Arc<FakeSocket>> {
            self.sockets.lock().unwrap().clone()
        }

        fn attempts(&self) -> u64 {
            self.attempts.load(AtomicOrdering::SeqCst)
        }
    }

    impl KrakenWsConnector for FakeWsConnector {
        fn connect(&self, url: String) -> ConnectFuture {
            let attempt = self.attempts.fetch_add(1, AtomicOrdering::SeqCst) + 1;
            if attempt <= self.fail_first_attempts.load(AtomicOrdering::SeqCst) {
                return Box::pin(async { Err("Network unavailable".to_string()) });
            }

            let (tx, rx) = oneshot::channel();
            let socket = Arc::new(FakeSocket {
                url,
                connect_tx: Mutex::new(Some(tx)),
                incoming_tx: Mutex::new(None),
                sent: Arc::new(Mutex::new(Vec::new())),
                closed_by_hub: Arc::new(AtomicBool::new(false)),
            });
            self.sockets.lock().unwrap().push(socket);
            Box::pin(async move { rx.await.unwrap_or_else(|_| Err("dropped".to_string())) })
        }
    }

    async fn flush_tasks() {
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
    }

    fn ohlc_frame(
        pair: &str,
        interval: u32,
        msg_type: &str,
        open_time_iso: &str,
        close: f64,
    ) -> String {
        json!({
            "channel": "ohlc",
            "type": msg_type,
            "data": [{
                "symbol": pair,
                "interval": interval,
                "interval_begin": open_time_iso,
                "open": 100.0,
                "high": 120.0,
                "low": 90.0,
                "close": close,
                "volume": 5.0
            }]
        })
        .to_string()
    }

    #[tokio::test(start_paused = true)]
    async fn opens_lazily_and_reports_connecting_and_live_with_snapshot_subscription() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );
        assert!(connector.sockets().is_empty());

        let rec = RecordingSink::new();
        let _guard = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, rec.as_sink())
            .await
            .unwrap();
        flush_tasks().await;

        let sockets = connector.sockets();
        assert_eq!(sockets.len(), 1);
        assert_eq!(sockets[0].url, DEFAULT_KRAKEN_WS_URL);
        assert_eq!(
            rec.snapshot(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        assert!(sockets[0].sent().is_empty());

        sockets[0].open();
        flush_tasks().await;

        assert_eq!(
            rec.snapshot(),
            vec![
                LiveRecord::Status {
                    status: ConnectionStatus::Reconnecting
                },
                LiveRecord::Status {
                    status: ConnectionStatus::Live
                }
            ]
        );
        let sent = sockets[0].sent();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "subscribe");
        assert!(sent[0]["req_id"].as_u64().is_some());
        assert_eq!(
            sent[0]["params"],
            json!({
                "channel": "ohlc",
                "symbol": ["BTC/USD"],
                "interval": 60,
                "snapshot": true
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn shares_channel_across_1d_1w_and_1m_with_correct_volume_modes_and_replays_latest() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let rec_1d = RecordingSink::new();
        let _g1 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::D1, rec_1d.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let socket = connector.sockets()[0].clone();
        socket.open();
        flush_tasks().await;

        // Weekly and monthly rollups share the daily upstream subscription.
        let rec_1w = RecordingSink::new();
        let _gw = hub
            .attach("KRAKEN:BTC/USD", Timeframe::W1, rec_1w.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        rec_1w.drain();

        // 1M shares the same (BTC/USD, 1440) upstream subscription.
        let rec_1m = RecordingSink::new();
        let _g2 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::M1, rec_1m.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 1);
        assert_eq!(socket.sent().len(), 1);
        assert_eq!(
            rec_1m.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
        rec_1d.drain();

        // Emit snapshot + newer update + older update (older must still forward without regressing latest).
        socket
            .emit_text(ohlc_frame(
                "BTC/USD",
                1440,
                "snapshot",
                "2024-01-02T00:00:00Z",
                110.0,
            ))
            .await;
        socket
            .emit_text(ohlc_frame(
                "BTC/USD",
                1440,
                "update",
                "2024-01-02T00:00:00Z",
                115.0,
            ))
            .await;
        socket
            .emit_text(ohlc_frame(
                "BTC/USD",
                1440,
                "update",
                "2024-01-01T00:00:00Z",
                99.0,
            ))
            .await;
        flush_tasks().await;

        let weekly_records = rec_1w.drain();
        assert_eq!(weekly_records.len(), 3);
        match &weekly_records[1] {
            LiveRecord::Ohlc { update } => {
                assert_eq!(update.timeframe, Timeframe::W1);
                assert_eq!(update.volume_mode, LiveVolumeMode::Daily);
                assert_eq!(update.open_time, 1_704_153_600);
            }
            other => panic!("expected weekly daily contribution, got {other:?}"),
        }
        let d1_records = rec_1d.drain();
        let m1_records = rec_1m.drain();
        assert_eq!(d1_records.len(), 3);
        assert_eq!(m1_records.len(), 3);

        // Verify volume_mode and older-update forwarding.
        match &d1_records[2] {
            LiveRecord::Ohlc { update } => {
                assert_eq!(update.timeframe, Timeframe::D1);
                assert_eq!(update.volume_mode, LiveVolumeMode::Total);
                assert_eq!(update.open_time, 1_704_067_200);
                assert_eq!(update.close, 99.0);
            }
            other => panic!("expected ohlc, got {other:?}"),
        }
        match &m1_records[1] {
            LiveRecord::Ohlc { update } => {
                assert_eq!(update.timeframe, Timeframe::M1);
                assert_eq!(update.volume_mode, LiveVolumeMode::Daily);
                assert_eq!(update.partial_volume, None);
                assert_eq!(update.open_time, 1_704_153_600);
                assert_eq!(update.close, 115.0);
            }
            other => panic!("expected ohlc, got {other:?}"),
        }

        // Late subscriber receives status THEN latest (Jan 2 close 115.0, NOT regressed to Jan 1 99.0).
        let late = RecordingSink::new();
        let _g3 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::M1, late.as_sink())
            .await
            .unwrap();
        let late_records = late.drain();
        assert_eq!(late_records.len(), 2);
        assert_eq!(
            late_records[0],
            LiveRecord::Status {
                status: ConnectionStatus::Live
            }
        );
        match &late_records[1] {
            LiveRecord::Ohlc { update } => {
                assert_eq!(update.open_time, 1_704_153_600);
                assert_eq!(update.close, 115.0);
                assert_eq!(update.volume_mode, LiveVolumeMode::Daily);
            }
            other => panic!("expected replay ohlc, got {other:?}"),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn retains_channel_during_five_second_grace_replays_on_reattach_and_closes_idle_socket() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let first = RecordingSink::new();
        let g1 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, first.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let sock0 = connector.sockets()[0].clone();
        sock0.open();
        flush_tasks().await;
        sock0
            .emit_text(ohlc_frame(
                "BTC/USD",
                60,
                "update",
                "2024-01-01T00:00:00Z",
                110.0,
            ))
            .await;
        flush_tasks().await;

        // Release first listener; grace timer starts (5s).
        g1.release();
        g1.release(); // idempotent
        flush_tasks().await;
        tokio::time::advance(Duration::from_millis(4_999)).await;
        flush_tasks().await;
        assert_eq!(sock0.sent().len(), 1);
        assert!(!sock0.is_closed_by_hub());

        // Reattach within grace: cancels teardown and replays latest immediately.
        let replacement = RecordingSink::new();
        let g2 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, replacement.as_sink())
            .await
            .unwrap();
        let repl_records = replacement.drain();
        assert_eq!(repl_records.len(), 2);
        assert_eq!(
            repl_records[0],
            LiveRecord::Status {
                status: ConnectionStatus::Live
            }
        );
        assert!(matches!(repl_records[1], LiveRecord::Ohlc { .. }));

        tokio::time::advance(Duration::from_millis(1)).await;
        flush_tasks().await;
        assert_eq!(sock0.sent().len(), 1);

        // Detach final listener and let full 5s grace expire.
        g2.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(5)).await;
        flush_tasks().await;

        let sent = sock0.sent();
        assert_eq!(sent.len(), 2);
        assert_eq!(
            sent[1],
            json!({
                "method": "unsubscribe",
                "params": {
                    "channel": "ohlc",
                    "symbol": ["BTC/USD"],
                    "interval": 60
                }
            })
        );
        assert!(sock0.is_closed_by_hub());

        // No reconnect happens while idle.
        tokio::time::advance(Duration::from_secs(60)).await;
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 1);

        // Fresh subscriber opens a new socket and does NOT receive cleared cache.
        let fresh = RecordingSink::new();
        let _g3 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, fresh.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 2);
        assert_eq!(
            fresh.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        connector.sockets()[1].open();
        flush_tasks().await;
        assert_eq!(
            fresh.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn applies_exponential_backoff_escalates_after_three_failures_and_resets_on_open() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let btc = RecordingSink::new();
        let eth = RecordingSink::new();
        let g_btc = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, btc.as_sink())
            .await
            .unwrap();
        let g_eth = hub
            .attach("KRAKEN:ETH/USD", Timeframe::H4, eth.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        connector.sockets()[0].open();
        flush_tasks().await;
        btc.drain();
        eth.drain();

        // Established socket drops -> reconnecting, 1s backoff.
        connector.sockets()[0].close();
        flush_tasks().await;
        assert_eq!(
            btc.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        assert_eq!(
            eth.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );

        let delays_ms = [1_000u64, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
        for (idx, delay) in delays_ms.iter().enumerate() {
            tokio::time::advance(Duration::from_millis(delay - 1)).await;
            flush_tasks().await;
            assert_eq!(connector.sockets().len(), idx + 1);

            tokio::time::advance(Duration::from_millis(1)).await;
            flush_tasks().await;
            assert_eq!(connector.sockets().len(), idx + 2);

            if idx < 6 {
                connector.sockets()[idx + 1].fail_connect();
                flush_tasks().await;
            }
            if idx == 2 {
                assert_eq!(
                    btc.drain(),
                    vec![LiveRecord::Status {
                        status: ConnectionStatus::Stale
                    }]
                );
                assert_eq!(
                    eth.drain(),
                    vec![LiveRecord::Status {
                        status: ConnectionStatus::Stale
                    }]
                );
            }
        }

        // Recovery on socket 7 resets failure counter and re-subscribes both channels.
        connector.sockets()[7].open();
        flush_tasks().await;
        assert_eq!(
            btc.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
        assert_eq!(
            eth.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
        assert_eq!(connector.sockets()[7].sent().len(), 2);

        // Next drop resets to 1s delay (proving open-based reset).
        connector.sockets()[7].close();
        flush_tasks().await;
        assert_eq!(
            btc.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        tokio::time::advance(Duration::from_millis(999)).await;
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 8);
        tokio::time::advance(Duration::from_millis(1)).await;
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 9);

        g_btc.release();
        g_eth.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(60)).await;
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 9);
    }

    #[tokio::test(start_paused = true)]
    async fn retries_initial_connect_failure_and_cancels_pending_reconnect_after_teardown() {
        let connector = FakeWsConnector::failing_first(1);
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let rec = RecordingSink::new();
        let guard = hub
            .attach("KRAKEN:BTC/USD", Timeframe::D1, rec.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(
            rec.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        assert!(connector.sockets().is_empty());

        tokio::time::advance(Duration::from_millis(999)).await;
        flush_tasks().await;
        assert!(connector.sockets().is_empty());

        tokio::time::advance(Duration::from_millis(1)).await;
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 1);

        connector.sockets()[0].fail_connect();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(2)).await;
        flush_tasks().await;
        connector.sockets()[1].fail_connect();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(4)).await;
        flush_tasks().await;
        connector.sockets()[2].fail_connect();
        flush_tasks().await;
        assert_eq!(
            rec.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Stale
            }]
        );

        // Detach and let grace expire; pending 8s reconnect must be cancelled.
        guard.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(60)).await;
        flush_tasks().await;
        assert_eq!(connector.attempts(), 4);

        let fresh = RecordingSink::new();
        let _g2 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::D1, fresh.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(
            fresh.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        assert_eq!(connector.sockets().len(), 4);
        connector.sockets()[3].open();
        flush_tasks().await;
        assert_eq!(
            fresh.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn isolates_rejected_channel_by_req_id_or_result_across_reconnect_until_teardown() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let rejected = RecordingSink::new();
        let healthy = RecordingSink::new();
        let g_rej = hub
            .attach("KRAKEN:BAD/USD", Timeframe::H1, rejected.as_sink())
            .await
            .unwrap();
        let g_ok = hub
            .attach("KRAKEN:ETH/USD", Timeframe::H4, healthy.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let sock0 = connector.sockets()[0].clone();
        sock0.open();
        flush_tasks().await;
        rejected.drain();
        healthy.drain();

        let bad_req_id = sock0
            .sent()
            .iter()
            .find(|m| m["params"]["symbol"] == json!(["BAD/USD"]))
            .unwrap()["req_id"]
            .as_u64()
            .unwrap();

        // Unrelated rejections are ignored.
        for msg in [
            json!({ "method": "unsubscribe", "success": false, "req_id": bad_req_id }),
            json!({ "method": "subscribe", "success": false, "req_id": -1 }),
            json!({ "method": "subscribe", "success": false }),
        ] {
            sock0.emit_text(msg.to_string()).await;
        }
        flush_tasks().await;
        assert!(rejected.drain().is_empty());

        // Matching req_id marks BAD/USD 1H stale while ETH/USD 4H stays live.
        sock0
            .emit_text(
                json!({
                    "method": "subscribe",
                    "success": false,
                    "req_id": bad_req_id,
                    "error": "Currency pair not supported"
                })
                .to_string(),
            )
            .await;
        flush_tasks().await;
        assert_eq!(
            rejected.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Stale
            }]
        );
        assert!(healthy.drain().is_empty());

        // Late subscriber to rejected channel immediately gets Stale without re-subscribing.
        let late_rej = RecordingSink::new();
        let g_late = hub
            .attach("KRAKEN:BAD/USD", Timeframe::H1, late_rej.as_sink())
            .await
            .unwrap();
        assert_eq!(
            late_rej.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Stale
            }]
        );
        assert_eq!(sock0.sent().len(), 2);

        // Reconnect skips rejected channel and never sends reconnecting/live to it.
        sock0.close();
        flush_tasks().await;
        assert_eq!(
            healthy.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Reconnecting
            }]
        );
        assert!(rejected.drain().is_empty());

        tokio::time::advance(Duration::from_secs(1)).await;
        flush_tasks().await;
        let sock1 = connector.sockets()[1].clone();
        sock1.open();
        flush_tasks().await;
        assert_eq!(
            healthy.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
        assert!(rejected.drain().is_empty());
        assert_eq!(sock1.sent().len(), 1);
        assert_eq!(sock1.sent()[0]["params"]["symbol"], json!(["ETH/USD"]));

        // After all rejected listeners leave + 5s grace teardown, fresh subscription is allowed.
        g_rej.release();
        g_late.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(5)).await;
        flush_tasks().await;
        // Rejected channel was not unsubscribed upstream.
        assert_eq!(sock1.sent().len(), 1);

        let fresh = RecordingSink::new();
        let _g_fresh = hub
            .attach("KRAKEN:BAD/USD", Timeframe::H1, fresh.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(
            fresh.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
        assert_eq!(sock1.sent().len(), 2);
        assert_eq!(sock1.sent()[1]["params"]["symbol"], json!(["BAD/USD"]));

        g_ok.release();
    }

    #[tokio::test(start_paused = true)]
    async fn non_kraken_instruments_receive_stale_without_opening_socket() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let rec = RecordingSink::new();
        let _guard = hub
            .attach("NASDAQ:AAPL", Timeframe::D1, rec.as_sink())
            .await
            .unwrap();
        flush_tasks().await;

        assert!(connector.sockets().is_empty());
        assert_eq!(
            rec.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Stale
            }]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn isolates_pair_and_interval_channels_and_ignores_malformed_frames() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let first = RecordingSink::new();
        let same = RecordingSink::new();
        let daily = RecordingSink::new();
        let eth = RecordingSink::new();

        let g_first = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, first.as_sink())
            .await
            .unwrap();
        let g_same = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, same.as_sink())
            .await
            .unwrap();
        let _g_daily = hub
            .attach("KRAKEN:BTC/USD", Timeframe::D1, daily.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let sock = connector.sockets()[0].clone();
        sock.open();
        flush_tasks().await;

        let _g_eth = hub
            .attach("KRAKEN:ETH/USD", Timeframe::H1, eth.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 1);
        assert_eq!(sock.sent().len(), 3);
        first.drain();
        same.drain();
        daily.drain();
        eth.drain();

        // Release only the first BTC/USD 1H listener; second keeps channel alive.
        g_first.release();
        g_first.release();
        flush_tasks().await;
        assert_eq!(sock.sent().len(), 3);

        // Malformed and unrelated frames are ignored.
        for raw in [
            "bad JSON".to_string(),
            "null".to_string(),
            "[]".to_string(),
            json!({ "channel": "heartbeat" }).to_string(),
            json!({ "channel": "status", "type": "update", "data": [] }).to_string(),
            json!({ "method": "subscribe", "success": true }).to_string(),
            json!({ "channel": "ohlc", "type": "update", "data": [null, { "symbol": "BTC/USD" }] })
                .to_string(),
        ] {
            sock.emit_text(raw).await;
        }
        flush_tasks().await;
        assert!(same.drain().is_empty());

        // Batched frame containing all 3 channels fans out strictly to matching channels.
        sock.emit_text(
            json!({
                "channel": "ohlc",
                "type": "update",
                "data": [
                    {
                        "symbol": "BTC/USD",
                        "interval": 60,
                        "interval_begin": "2024-01-01T01:00:00Z",
                        "open": 100.0,
                        "high": 120.0,
                        "low": 90.0,
                        "close": 110.0,
                        "volume": 5.0
                    },
                    {
                        "symbol": "BTC/USD",
                        "interval": 1440,
                        "interval_begin": "2024-01-01T00:00:00Z",
                        "open": 100.0,
                        "high": 120.0,
                        "low": 90.0,
                        "close": 111.0,
                        "volume": 6.0
                    },
                    {
                        "symbol": "ETH/USD",
                        "interval": 60,
                        "interval_begin": "2024-01-01T01:00:00Z",
                        "open": 200.0,
                        "high": 220.0,
                        "low": 190.0,
                        "close": 210.0,
                        "volume": 7.0
                    }
                ]
            })
            .to_string(),
        )
        .await;
        flush_tasks().await;

        assert!(first.drain().is_empty());
        assert_eq!(same.drain().len(), 1);
        assert_eq!(daily.drain().len(), 1);
        assert_eq!(eth.drain().len(), 1);

        // Releasing the last BTC/USD 1H listener unsubscribes only that channel after 5s grace.
        g_same.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(5)).await;
        flush_tasks().await;
        assert_eq!(sock.sent().len(), 4);
        assert_eq!(
            sock.sent()[3],
            json!({
                "method": "unsubscribe",
                "params": { "channel": "ohlc", "symbol": ["BTC/USD"], "interval": 60 }
            })
        );
        assert!(!sock.is_closed_by_hub());
    }

    #[tokio::test(start_paused = true)]
    async fn isolates_rejected_channel_matched_by_result_when_req_id_is_omitted() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let rejected = RecordingSink::new();
        let healthy = RecordingSink::new();
        let _g1 = hub
            .attach("KRAKEN:ETH/USD", Timeframe::H1, rejected.as_sink())
            .await
            .unwrap();
        let _g2 = hub
            .attach("KRAKEN:ETH/USD", Timeframe::H4, healthy.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let sock = connector.sockets()[0].clone();
        sock.open();
        flush_tasks().await;
        rejected.drain();
        healthy.drain();

        sock.emit_text(
            json!({
                "method": "subscribe",
                "success": false,
                "result": { "channel": "ohlc", "symbol": "ETH/USD", "interval": 60 },
                "error": "Unsupported pair"
            })
            .to_string(),
        )
        .await;
        flush_tasks().await;

        assert_eq!(
            rejected.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Stale
            }]
        );
        assert!(healthy.drain().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn ignores_stale_events_from_superseded_socket_generation() {
        let connector = FakeWsConnector::new();
        let hub = KrakenLiveHub::with_connector(
            None,
            Arc::clone(&connector) as Arc<dyn KrakenWsConnector>,
            DEFAULT_IDLE_GRACE_PERIOD,
        );

        let first = RecordingSink::new();
        let g1 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, first.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        let stale_sock = connector.sockets()[0].clone();

        // Detach before stale_sock ever opens and let grace expire so generation advances.
        g1.release();
        flush_tasks().await;
        tokio::time::advance(Duration::from_secs(5)).await;
        flush_tasks().await;

        // Attach fresh subscriber -> opens socket generation 2.
        let second = RecordingSink::new();
        let _g2 = hub
            .attach("KRAKEN:BTC/USD", Timeframe::H1, second.as_sink())
            .await
            .unwrap();
        flush_tasks().await;
        assert_eq!(connector.sockets().len(), 2);
        second.drain();

        // Late open on superseded socket 0 must be ignored completely.
        stale_sock.open();
        flush_tasks().await;
        assert!(second.drain().is_empty());

        // Opening socket 1 brings the hub live cleanly.
        connector.sockets()[1].open();
        flush_tasks().await;
        assert_eq!(
            second.drain(),
            vec![LiveRecord::Status {
                status: ConnectionStatus::Live
            }]
        );
    }

    #[tokio::test]
    async fn delivers_real_websocket_forming_candles_through_live_delivery_manager() {
        use tokio::net::TcpListener;

        use crate::live::{FrameSender, LiveDeliveryManager, LiveFrame, LiveHealth, LiveToken};

        struct VecFrameSender {
            frames: Arc<Mutex<Vec<LiveFrame>>>,
        }

        impl FrameSender for VecFrameSender {
            fn send(&self, frame: LiveFrame) -> Result<(), String> {
                self.frames.lock().unwrap().push(frame);
                Ok(())
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let ws_url = format!("ws://{addr}/v2");

        let server_task = tokio::spawn(async move {
            let (tcp_stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp_stream).await.unwrap();

            // Receive subscribe message from KrakenLiveHub.
            let first = ws.next().await.unwrap().unwrap();
            let sub_json: Value = serde_json::from_str(first.to_text().unwrap()).unwrap();
            assert_eq!(sub_json["method"], "subscribe");
            assert_eq!(sub_json["params"]["symbol"], json!(["BTC/USD"]));
            assert_eq!(sub_json["params"]["interval"], 1440);
            assert_eq!(sub_json["params"]["snapshot"], true);

            // Send Ping (must be answered with Pong) + OHLC update.
            ws.send(Message::Ping(vec![1, 2, 3].into())).await.unwrap();
            ws.send(Message::Text(
                ohlc_frame("BTC/USD", 1440, "update", "2024-02-02T00:00:00Z", 45_123.5).into(),
            ))
            .await
            .unwrap();

            // Wait for unsubscribe on teardown (after short test grace period).
            let mut saw_unsub = false;
            while let Some(Ok(msg)) = ws.next().await {
                if let Message::Text(text) = msg {
                    let parsed: Value = serde_json::from_str(&text).unwrap();
                    if parsed["method"] == "unsubscribe" {
                        saw_unsub = true;
                        break;
                    }
                }
            }
            assert!(
                saw_unsub,
                "expected upstream unsubscribe after grace period"
            );
        });

        let hub = Arc::new(KrakenLiveHub::with_connector(
            Some(ws_url),
            Arc::new(TokioTungsteniteConnector),
            Duration::from_millis(50),
        ));
        let manager = LiveDeliveryManager::with_default_budgets(hub);

        let frames = Arc::new(Mutex::new(Vec::<LiveFrame>::new()));
        let token = LiveToken {
            id: "real-ws-sub".to_string(),
            generation: 1,
        };
        manager
            .subscribe_live(
                "main",
                token.clone(),
                "KRAKEN:BTC/USD",
                "1M",
                Box::new(VecFrameSender {
                    frames: Arc::clone(&frames),
                }),
            )
            .await
            .unwrap();

        // Acknowledge frames as they arrive until we observe Live + OHLC Daily update.
        let mut last_acked = 0u64;
        let mut saw_live = false;
        let mut saw_ohlc = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline && !(saw_live && saw_ohlc) {
            let pending: Vec<LiveFrame> = frames.lock().unwrap().drain(..).collect();
            for frame in pending {
                assert_eq!(frame.sequence, last_acked + 1);
                for record in &frame.records {
                    match record {
                        LiveRecord::Status {
                            status: ConnectionStatus::Live,
                        } => saw_live = true,
                        LiveRecord::Ohlc { update } => {
                            assert_eq!(update.instrument, "KRAKEN:BTC/USD");
                            assert_eq!(update.timeframe, Timeframe::M1);
                            assert_eq!(update.volume_mode, LiveVolumeMode::Daily);
                            assert_eq!(update.close, 45_123.5);
                            saw_ohlc = true;
                        }
                        _ => {}
                    }
                }
                last_acked = frame.sequence;
                let health = manager.ack_live("main", &token, last_acked).unwrap();
                assert_eq!(health, LiveHealth::Active);
            }
            if !(saw_live && saw_ohlc) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        assert!(saw_live, "expected Live status over real WebSocket");
        assert!(saw_ohlc, "expected OHLC update over real WebSocket");

        manager.unsubscribe_live("main", &token).unwrap();
        tokio::time::timeout(Duration::from_secs(5), server_task)
            .await
            .expect("server task timed out waiting for unsubscribe")
            .unwrap();
    }
}
