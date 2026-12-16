use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::{Notify, mpsc};
use tokio::time::advance;
use tokio_tungstenite::tungstenite::Message;

use crate::ipc::IpcErrorCode;
use crate::live::source::LiveSinkTarget;
use crate::live::{
    ConnectionStatus, FrameSender, LiveDeliveryBudgets, LiveDeliveryManager, LiveFrame,
    LiveOhlcUpdate, LiveRecord, LiveRecordSink, LiveSource, LiveToken, LiveVolumeMode, PushResult,
};
use crate::market::Timeframe;
use crate::provider_settings::{AlpacaFeed, AlpacaRuntimeConfig};
use crate::providers::alpaca::{AlpacaApiError, parse_rfc3339_to_unix_seconds};

use super::{
    AlpacaClockSnapshot, AlpacaLiveHub, AlpacaLiveHubOptions, AlpacaMarketClock, AlpacaWsTransport,
    ClockFuture, SocketEvent, SocketHandle, TungsteniteAlpacaTransport,
};

struct RecordingSink {
    records: Mutex<Vec<LiveRecord>>,
}

impl RecordingSink {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            records: Mutex::new(Vec::new()),
        })
    }

    fn statuses(&self) -> Vec<ConnectionStatus> {
        self.records
            .lock()
            .unwrap()
            .iter()
            .filter_map(|r| match r {
                LiveRecord::Status { status } => Some(*status),
                LiveRecord::Ohlc { .. } => None,
            })
            .collect()
    }

    fn updates(&self) -> Vec<LiveOhlcUpdate> {
        self.records
            .lock()
            .unwrap()
            .iter()
            .filter_map(|r| match r {
                LiveRecord::Ohlc { update } => Some(update.clone()),
                LiveRecord::Status { .. } => None,
            })
            .collect()
    }
}

impl LiveSinkTarget for RecordingSink {
    fn push_record(&self, record: LiveRecord) -> PushResult {
        self.records.lock().unwrap().push(record);
        PushResult::Accepted
    }
}

#[derive(Clone)]
struct FakeSocket {
    url: String,
    generation: u64,
    events_tx: mpsc::Sender<(u64, SocketEvent)>,
    sent: Arc<Mutex<Vec<Value>>>,
    closed: Arc<AtomicBool>,
}

impl FakeSocket {
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    fn sent_messages(&self) -> Vec<Value> {
        self.sent.lock().unwrap().clone()
    }

    async fn open(&self) {
        let _ = self
            .events_tx
            .send((self.generation, SocketEvent::Open))
            .await;
        settle().await;
    }

    async fn send_payload(&self, payload: Value) {
        let _ = self
            .events_tx
            .send((self.generation, SocketEvent::Message(payload.to_string())))
            .await;
        settle().await;
    }

    async fn authenticate(&self) {
        self.open().await;
        self.send_payload(json!([{ "T": "success", "msg": "connected" }]))
            .await;
        self.send_payload(json!([{ "T": "success", "msg": "authenticated" }]))
            .await;
    }

    async fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let _ = self
            .events_tx
            .send((self.generation, SocketEvent::Closed))
            .await;
        settle().await;
    }
}

#[derive(Default)]
struct FakeWsTransport {
    sockets: Mutex<Vec<FakeSocket>>,
}

impl FakeWsTransport {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn socket(&self, index: usize) -> FakeSocket {
        self.sockets.lock().unwrap()[index].clone()
    }

    fn count(&self) -> usize {
        self.sockets.lock().unwrap().len()
    }
}

impl AlpacaWsTransport for FakeWsTransport {
    fn connect(
        &self,
        url: String,
        generation: u64,
        events_tx: mpsc::Sender<(u64, SocketEvent)>,
    ) -> Result<SocketHandle, String> {
        let (outbound_tx, mut outbound_rx) = mpsc::channel::<String>(64);
        let (close_tx, close_rx) = tokio::sync::oneshot::channel::<()>();
        let sent = Arc::new(Mutex::new(Vec::new()));
        let closed = Arc::new(AtomicBool::new(false));

        let sent_for_task = Arc::clone(&sent);
        let closed_for_task = Arc::clone(&closed);
        tokio::spawn(async move {
            let mut close_rx = close_rx;
            loop {
                tokio::select! {
                    biased;
                    _ = &mut close_rx => {
                        while let Ok(text) = outbound_rx.try_recv() {
                            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                                sent_for_task.lock().unwrap().push(val);
                            }
                        }
                        closed_for_task.store(true, Ordering::Release);
                        break;
                    }
                    msg = outbound_rx.recv() => {
                        let Some(text) = msg else {
                            closed_for_task.store(true, Ordering::Release);
                            break;
                        };
                        if let Ok(val) = serde_json::from_str::<Value>(&text) {
                            sent_for_task.lock().unwrap().push(val);
                        }
                    }
                }
            }
        });

        let fake = FakeSocket {
            url,
            generation,
            events_tx,
            sent,
            closed,
        };
        self.sockets.lock().unwrap().push(fake);
        Ok(SocketHandle::new(outbound_tx, close_tx))
    }
}

async fn settle() {
    for _ in 0..8 {
        tokio::task::yield_now().await;
    }
}

const TEST_START_MS: i64 = 1_737_471_600_000; // 2025-01-21T15:00:00Z

struct FakeMarketClock {
    result: Mutex<Result<AlpacaClockSnapshot, AlpacaApiError>>,
    calls: AtomicUsize,
    gate: Mutex<Option<Arc<Notify>>>,
}

impl FakeMarketClock {
    fn open(next_close_ms: i64) -> Arc<Self> {
        Arc::new(Self {
            result: Mutex::new(Ok(AlpacaClockSnapshot {
                is_open: true,
                timestamp_ms: TEST_START_MS,
                next_open_ms: TEST_START_MS + 86_400_000,
                next_close_ms,
            })),
            calls: AtomicUsize::new(0),
            gate: Mutex::new(None),
        })
    }

    fn closed(next_open_ms: i64) -> Arc<Self> {
        Arc::new(Self {
            result: Mutex::new(Ok(AlpacaClockSnapshot {
                is_open: false,
                timestamp_ms: TEST_START_MS,
                next_open_ms,
                next_close_ms: next_open_ms + 23_400_000,
            })),
            calls: AtomicUsize::new(0),
            gate: Mutex::new(None),
        })
    }

    fn set_snapshot(&self, is_open: bool, next_open_ms: i64, next_close_ms: i64) {
        *self.result.lock().unwrap() = Ok(AlpacaClockSnapshot {
            is_open,
            timestamp_ms: TEST_START_MS,
            next_open_ms,
            next_close_ms,
        });
    }

    fn set_error(&self, err: AlpacaApiError) {
        *self.result.lock().unwrap() = Err(err);
    }

    fn set_gate(&self, gate: Option<Arc<Notify>>) {
        *self.gate.lock().unwrap() = gate;
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl AlpacaMarketClock for FakeMarketClock {
    fn get_clock(&self, _config: &AlpacaRuntimeConfig) -> ClockFuture<'_> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let gate = self.gate.lock().unwrap().clone();
        Box::pin(async move {
            if let Some(g) = gate {
                g.notified().await;
            }
            self.result.lock().unwrap().clone()
        })
    }

    fn clear_cache(&self) {}
}

fn test_config(feed: AlpacaFeed) -> AlpacaRuntimeConfig {
    AlpacaRuntimeConfig {
        key_id: "PK_KEY".to_string(),
        secret_key: "SECRET_KEY".to_string(),
        feed,
        paper: true,
    }
}

fn spawn_hub(feed: AlpacaFeed) -> (AlpacaLiveHub, Arc<FakeWsTransport>) {
    let (hub, transport, _, _) =
        spawn_hub_with(feed, 30, FakeMarketClock::open(TEST_START_MS + 3_600_000));
    (hub, transport)
}

fn spawn_hub_with(
    feed: AlpacaFeed,
    max_symbols: usize,
    clock: Arc<FakeMarketClock>,
) -> (
    AlpacaLiveHub,
    Arc<FakeWsTransport>,
    Arc<FakeMarketClock>,
    Arc<AtomicI64>,
) {
    let transport = FakeWsTransport::new();
    let now_ms = Arc::new(AtomicI64::new(TEST_START_MS));
    let now_reader = Arc::clone(&now_ms);
    let hub = AlpacaLiveHub::spawn(AlpacaLiveHubOptions {
        initial_config: Some(test_config(feed)),
        max_symbols,
        transport: transport.clone(),
        clock: clock.clone(),
        now_ms: Arc::new(move || now_reader.load(Ordering::SeqCst)),
        ..Default::default()
    });
    (hub, transport, clock, now_ms)
}

#[tokio::test(start_paused = true)]
async fn connects_lazily_requires_both_intraday_streams_aggregates_and_replays_latest_candle() {
    let (hub, transport) = spawn_hub(AlpacaFeed::DelayedSip);
    assert_eq!(transport.count(), 0);

    let sink1 = RecordingSink::new();
    let guard1 = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink1) as _),
        )
        .await
        .unwrap();
    settle().await;

    assert_eq!(transport.count(), 1);
    let ws = transport.socket(0);
    assert_eq!(ws.url, "wss://stream.data.alpaca.markets/v2/delayed_sip");
    assert_eq!(sink1.statuses(), vec![ConnectionStatus::Reconnecting]);

    ws.authenticate().await;
    assert_eq!(
        ws.sent_messages(),
        vec![
            json!({ "action": "auth", "key": "PK_KEY", "secret": "SECRET_KEY" }),
            json!({ "action": "subscribe", "bars": ["AAPL"], "updatedBars": ["AAPL"] }),
        ]
    );
    // Auth alone does not mark feed ready
    assert_eq!(sink1.statuses(), vec![ConnectionStatus::Reconnecting]);

    // Partial ack (only bars) does not mark ready
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": [], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(sink1.statuses(), vec![ConnectionStatus::Reconnecting]);

    // Complete ack with both bars and updatedBars marks Delayed
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        sink1.statuses(),
        vec![ConnectionStatus::Reconnecting, ConnectionStatus::Delayed]
    );

    // Send 15:00Z bar + 15:00Z updatedBar in same frame
    ws.send_payload(json!([
        {
            "T": "b",
            "S": "AAPL",
            "o": 190.0,
            "h": 191.0,
            "l": 189.5,
            "c": 190.5,
            "v": 1000.0,
            "t": "2025-01-21T15:00:00Z"
        },
        {
            "T": "u",
            "S": "AAPL",
            "o": 190.0,
            "h": 192.0,
            "l": 189.5,
            "c": 191.25,
            "v": 1400.0,
            "t": "2025-01-21T15:00:00Z"
        }
    ]))
    .await;

    let expected_open_time = parse_rfc3339_to_unix_seconds("2025-01-21T15:00:00Z").unwrap();
    let updates1 = sink1.updates();
    assert_eq!(updates1.len(), 2);
    assert_eq!(
        updates1[1],
        LiveOhlcUpdate {
            instrument: "NASDAQ:AAPL".to_string(),
            timeframe: Timeframe::H1,
            volume_mode: LiveVolumeMode::Total,
            open_time: expected_open_time,
            open: 190.0,
            high: 192.0,
            low: 189.5,
            close: 191.25,
            volume: 1400.0,
            partial_volume: Some(true),
        }
    );

    // Second subscriber shares the same socket and immediately receives replayed latest Forming Candle
    let sink2 = RecordingSink::new();
    let guard2 = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink2) as _),
        )
        .await
        .unwrap();
    settle().await;

    assert_eq!(transport.count(), 1);
    assert_eq!(sink2.statuses(), vec![ConnectionStatus::Delayed]);
    assert_eq!(sink2.updates(), vec![updates1[1].clone()]);

    // Unsubscribe both; after 5s grace period, sends unsubscribe and closes socket
    drop(guard1);
    drop(guard2);
    settle().await;
    advance(Duration::from_millis(4_999)).await;
    settle().await;
    assert!(!ws.is_closed());

    advance(Duration::from_millis(1)).await;
    settle().await;
    assert_eq!(
        ws.sent_messages().last().unwrap(),
        &json!({ "action": "unsubscribe", "bars": ["AAPL"], "updatedBars": ["AAPL"] })
    );
    assert!(ws.is_closed());
}

#[tokio::test(start_paused = true)]
async fn serializes_subscriptions_isolates_attributable_rejection_and_shares_across_1h_and_4h() {
    let (hub, transport) = spawn_hub(AlpacaFeed::DelayedSip);

    let s_1h = RecordingSink::new();
    let s_4h = RecordingSink::new();
    let s_msft = RecordingSink::new();

    let _g1 = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_1h) as _),
        )
        .await
        .unwrap();
    let _g2 = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H4,
            LiveRecordSink::new(Arc::downgrade(&s_4h) as _),
        )
        .await
        .unwrap();
    let _g3 = hub
        .attach(
            "NASDAQ:MSFT",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_msft) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    assert_eq!(
        ws.sent_messages(),
        vec![
            json!({ "action": "auth", "key": "PK_KEY", "secret": "SECRET_KEY" }),
            json!({ "action": "subscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] }),
        ]
    );
    assert_eq!(
        s_msft.statuses().last(),
        Some(&ConnectionStatus::Reconnecting)
    );

    // Upstream 405 rejects only TSLA intraday (shared by 1H and 4H) and advances to MSFT
    ws.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert_eq!(s_1h.statuses().last(), Some(&ConnectionStatus::Stale));
    assert_eq!(s_4h.statuses().last(), Some(&ConnectionStatus::Stale));
    assert_eq!(
        s_msft.statuses().last(),
        Some(&ConnectionStatus::Reconnecting)
    );
    assert_eq!(
        ws.sent_messages().last().unwrap(),
        &json!({ "action": "subscribe", "bars": ["MSFT"], "updatedBars": ["MSFT"] })
    );

    // MSFT succeeds without disturbing TSLA rejection
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["MSFT"], "updatedBars": ["MSFT"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(s_msft.statuses().last(), Some(&ConnectionStatus::Delayed));
    assert_eq!(s_1h.statuses().last(), Some(&ConnectionStatus::Stale));

    // Late subscriber to TSLA 4H immediately sees Stale and does not re-send subscribe
    let sent_before_late = ws.sent_messages().len();
    let s_late = RecordingSink::new();
    let _g_late = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H4,
            LiveRecordSink::new(Arc::downgrade(&s_late) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(s_late.statuses(), vec![ConnectionStatus::Stale]);
    assert_eq!(ws.sent_messages().len(), sent_before_late);
}

#[tokio::test(start_paused = true)]
async fn retains_shared_rejection_during_grace_and_discards_after_final_channel_leaves() {
    let (hub, transport) = spawn_hub(AlpacaFeed::DelayedSip);

    let s_aapl = RecordingSink::new();
    let _g_aapl = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_aapl) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;

    let s_first = RecordingSink::new();
    let g_first = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_first) as _),
        )
        .await
        .unwrap();
    settle().await;
    ws.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert_eq!(s_first.statuses().last(), Some(&ConnectionStatus::Stale));

    drop(g_first);
    settle().await;
    advance(Duration::from_millis(4_999)).await;
    settle().await;

    // Sibling joining before grace expires still sees Stale
    let s_sibling = RecordingSink::new();
    let g_sibling = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H4,
            LiveRecordSink::new(Arc::downgrade(&s_sibling) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(s_sibling.statuses(), vec![ConnectionStatus::Stale]);

    // Both channels leave and full 5s grace elapses -> rejection discarded
    advance(Duration::from_millis(1)).await;
    settle().await;
    drop(g_sibling);
    settle().await;
    advance(Duration::from_secs(5)).await;
    settle().await;

    let s_fresh = RecordingSink::new();
    let _g_fresh = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_fresh) as _),
        )
        .await
        .unwrap();
    settle().await;

    assert_eq!(s_fresh.statuses(), vec![ConnectionStatus::Reconnecting]);
    assert_eq!(
        ws.sent_messages().last().unwrap(),
        &json!({ "action": "subscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] })
    );
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL", "TSLA"], "updatedBars": ["AAPL", "TSLA"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(s_fresh.statuses().last(), Some(&ConnectionStatus::Delayed));
}

#[tokio::test(start_paused = true)]
async fn times_out_missing_acks_escalates_stale_after_three_uses_capped_backoff_and_ignores_obsolete_sockets()
 {
    let (hub, transport) = spawn_hub(AlpacaFeed::DelayedSip);

    let sink = RecordingSink::new();
    let _guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let expected_backoffs = [2_000u64, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (index, backoff_ms) in expected_backoffs.iter().enumerate() {
        let ws = transport.socket(index);
        ws.authenticate().await;
        advance(Duration::from_millis(9_999)).await;
        settle().await;
        assert!(!ws.is_closed());

        advance(Duration::from_millis(1)).await;
        settle().await;
        assert!(ws.is_closed());

        let expected_status = if index >= 2 {
            ConnectionStatus::Stale
        } else {
            ConnectionStatus::Reconnecting
        };
        assert_eq!(sink.statuses().last(), Some(&expected_status));

        advance(Duration::from_millis(*backoff_ms - 1)).await;
        settle().await;
        assert_eq!(transport.count(), index + 1);

        advance(Duration::from_millis(1)).await;
        settle().await;
        assert_eq!(transport.count(), index + 2);
    }

    // Socket 6 authenticates: auth alone must NOT reset Stale status
    let ws6 = transport.socket(6);
    ws6.authenticate().await;
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Stale));

    // Obsolete socket 0 sending subscription ack or bars must be ignored
    let ws0 = transport.socket(0);
    ws0.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    ws0.send_payload(json!([{
        "T": "b",
        "S": "AAPL",
        "o": 100.0,
        "h": 101.0,
        "l": 99.0,
        "c": 100.5,
        "v": 50.0,
        "t": "2025-01-21T15:00:00Z"
    }]))
    .await;
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Stale));
    assert!(sink.updates().is_empty());

    // Socket 6 confirming subscription resets failure streak and transitions to Delayed
    ws6.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Delayed));

    // Subsequent close uses fresh 1s base backoff (failure streak was reset!)
    ws6.close().await;
    advance(Duration::from_secs(1)).await;
    settle().await;
    assert_eq!(transport.count(), 8);
}

#[tokio::test(start_paused = true)]
async fn recovers_from_contradictory_snapshot_and_suppresses_bars_from_same_frame() {
    let (hub, transport) = spawn_hub(AlpacaFeed::Iex);

    let sink = RecordingSink::new();
    let _g = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Live));

    // Uncorrelated subscription snapshot adding TSLA + a bar in the same frame triggers recovery and drops the bar
    ws.send_payload(json!([
        { "T": "subscription", "bars": ["AAPL", "TSLA"], "updatedBars": ["AAPL", "TSLA"], "dailyBars": [] },
        {
            "T": "b",
            "S": "AAPL",
            "o": 100.0,
            "h": 101.0,
            "l": 99.0,
            "c": 100.0,
            "v": 10.0,
            "t": "2025-01-21T15:00:00Z"
        }
    ]))
    .await;

    assert!(ws.is_closed());
    assert_eq!(
        sink.statuses().last(),
        Some(&ConnectionStatus::Reconnecting)
    );
    assert!(sink.updates().is_empty());
}

#[tokio::test(start_paused = true)]
async fn recovers_when_error_follows_partial_subscription_and_resolves_abandoned_inflight_sub() {
    // Error after partial subscription triggers socket close & recovery
    let (hub1, transport1) = spawn_hub(AlpacaFeed::DelayedSip);
    let s1 = RecordingSink::new();
    let _g1 = hub1
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s1) as _),
        )
        .await
        .unwrap();
    settle().await;
    let ws1 = transport1.socket(0);
    ws1.authenticate().await;
    ws1.send_payload(
        json!([{ "T": "subscription", "bars": ["TSLA"], "updatedBars": [], "dailyBars": [] }]),
    )
    .await;
    ws1.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert!(ws1.is_closed());
    assert_eq!(ws1.sent_messages().len(), 2);

    // Abandoned in-flight subscription resolves before unsubscribing and accepts returning subscriber
    let (hub2, transport2) = spawn_hub(AlpacaFeed::DelayedSip);
    let s_abandoned = RecordingSink::new();
    let g_abandoned = hub2
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_abandoned) as _),
        )
        .await
        .unwrap();
    let s_other = RecordingSink::new();
    let _g_other = hub2
        .attach(
            "NASDAQ:MSFT",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_other) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws2 = transport2.socket(0);
    ws2.authenticate().await;
    drop(g_abandoned);
    settle().await;
    advance(Duration::from_secs(5)).await;
    settle().await;
    // Still waiting for TSLA subscribe ack; no unsubscribe sent yet
    assert_eq!(ws2.sent_messages().len(), 2);

    ws2.send_payload(
        json!([{ "T": "subscription", "bars": ["TSLA"], "updatedBars": ["TSLA"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        ws2.sent_messages().last().unwrap(),
        &json!({ "action": "unsubscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] })
    );

    // Returning subscriber joins while unsubscribe is in flight
    let s_returning = RecordingSink::new();
    let _g_returning = hub2
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&s_returning) as _),
        )
        .await
        .unwrap();
    settle().await;

    // Partial unsubscribe ack (bars removed, updatedBars still present) does not re-subscribe yet
    ws2.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": ["TSLA"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        ws2.sent_messages().last().unwrap()["action"],
        json!("unsubscribe")
    );

    // Full unsubscribe ack triggers fresh subscribe for returning TSLA subscriber
    ws2.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        ws2.sent_messages().last().unwrap(),
        &json!({ "action": "subscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] })
    );
    ws2.send_payload(
        json!([{ "T": "subscription", "bars": ["TSLA"], "updatedBars": ["TSLA"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        s_returning.statuses().last(),
        Some(&ConnectionStatus::Delayed)
    );
}

#[tokio::test(start_paused = true)]
async fn rejects_unconfigured_alpaca_and_handles_config_updates_and_channel_invalidation() {
    let transport = FakeWsTransport::new();
    let clock = FakeMarketClock::open(TEST_START_MS + 3_600_000);
    let hub = AlpacaLiveHub::spawn(AlpacaLiveHubOptions {
        initial_config: None,
        transport: transport.clone(),
        clock,
        now_ms: Arc::new(|| TEST_START_MS),
        ..Default::default()
    });

    let sink = RecordingSink::new();
    let err = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap_err();
    assert_eq!(err.code, IpcErrorCode::ProviderUnavailable);

    // Configure Alpaca and subscribe
    hub.update_config(Some(test_config(AlpacaFeed::Sip)));
    settle().await;
    let _guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    ws.send_payload(json!([{
        "T": "b",
        "S": "AAPL",
        "o": 200.0,
        "h": 202.0,
        "l": 199.0,
        "c": 201.0,
        "v": 500.0,
        "t": "2025-01-21T15:00:00Z"
    }]))
    .await;
    assert_eq!(sink.updates().len(), 1);

    // Coordinated historical invalidation clears replay snapshot and aggregator state
    hub.invalidate_channel("NASDAQ:AAPL", Timeframe::H1);
    settle().await;
    let late_sink = RecordingSink::new();
    let _late_guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&late_sink) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert!(late_sink.updates().is_empty());

    // Clearing credentials disconnects socket and marks subscribers Stale
    hub.update_config(None);
    settle().await;
    assert!(ws.is_closed());
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Stale));
}

struct CollectingFrameSender {
    frames: Arc<Mutex<Vec<LiveFrame>>>,
}

impl FrameSender for CollectingFrameSender {
    fn send(&self, frame: LiveFrame) -> Result<(), String> {
        self.frames.lock().unwrap().push(frame);
        Ok(())
    }
}

/// Native integration test exercising a real local TCP fake Alpaca WebSocket server
/// through `TungsteniteAlpacaTransport` -> `AlpacaLiveHub` -> `LiveDeliveryManager`
/// covering intraday readiness, aggregated Forming Candle delivery, acknowledgement, and 405 rejection.
#[tokio::test]
async fn native_fake_ws_server_delivers_intraday_forming_candles_and_isolates_rejection() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();

        // Send connected
        ws.send(Message::Text(
            json!([{ "T": "success", "msg": "connected" }])
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

        // Expect auth
        let auth_raw = ws.next().await.unwrap().unwrap().into_text().unwrap();
        let auth_json: Value = serde_json::from_str(&auth_raw).unwrap();
        assert_eq!(auth_json["action"], "auth");
        assert_eq!(auth_json["key"], "PK_KEY");

        ws.send(Message::Text(
            json!([{ "T": "success", "msg": "authenticated" }])
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

        // Expect AAPL intraday subscribe
        let sub1_raw = ws.next().await.unwrap().unwrap().into_text().unwrap();
        let sub1_json: Value = serde_json::from_str(&sub1_raw).unwrap();
        assert_eq!(
            sub1_json,
            json!({ "action": "subscribe", "bars": ["AAPL"], "updatedBars": ["AAPL"] })
        );

        // Send full intraday confirmation + minute bar + updatedBar
        ws.send(Message::Text(
            json!([
                { "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] },
                {
                    "T": "b",
                    "S": "AAPL",
                    "o": 185.0,
                    "h": 186.5,
                    "l": 184.5,
                    "c": 186.0,
                    "v": 2000.0,
                    "t": "2025-01-21T15:00:00Z"
                },
                {
                    "T": "u",
                    "S": "AAPL",
                    "o": 185.0,
                    "h": 187.0,
                    "l": 184.5,
                    "c": 186.75,
                    "v": 2600.0,
                    "t": "2025-01-21T15:00:00Z"
                }
            ])
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

        // Expect TSLA intraday subscribe -> reject with 405
        let sub2_raw = ws.next().await.unwrap().unwrap().into_text().unwrap();
        let sub2_json: Value = serde_json::from_str(&sub2_raw).unwrap();
        assert_eq!(
            sub2_json,
            json!({ "action": "subscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] })
        );
        ws.send(Message::Text(
            json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }])
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

        // Keep socket open briefly until client closes
        let _ = tokio::time::timeout(Duration::from_secs(2), ws.next()).await;
    });

    let hub = AlpacaLiveHub::spawn(AlpacaLiveHubOptions {
        initial_config: Some(test_config(AlpacaFeed::DelayedSip)),
        ws_base_url_override: Some(format!("ws://{addr}/v2")),
        transport: Arc::new(TungsteniteAlpacaTransport::new()),
        clock: FakeMarketClock::open(TEST_START_MS + 3_600_000),
        now_ms: Arc::new(|| TEST_START_MS),
        ..Default::default()
    });

    let manager = LiveDeliveryManager::new(Arc::new(hub.clone()), LiveDeliveryBudgets::default());

    let frames_aapl = Arc::new(Mutex::new(Vec::new()));
    let token_aapl = LiveToken {
        id: "sub-aapl".to_string(),
        generation: 1,
    };
    manager
        .subscribe_live(
            "main",
            token_aapl.clone(),
            "NASDAQ:AAPL",
            "1H",
            Box::new(CollectingFrameSender {
                frames: Arc::clone(&frames_aapl),
            }),
        )
        .await
        .unwrap();

    // Ack frames as they arrive until we observe Delayed + aggregated 1H Forming Candle
    let mut last_acked = 0u64;
    let mut saw_delayed = false;
    let mut saw_updated_candle = false;
    for _ in 0..40 {
        let current_frames = frames_aapl.lock().unwrap().clone();
        for frame in current_frames {
            if frame.sequence > last_acked {
                for record in &frame.records {
                    match record {
                        LiveRecord::Status {
                            status: ConnectionStatus::Delayed,
                        } => saw_delayed = true,
                        LiveRecord::Ohlc { update }
                            if update.instrument == "NASDAQ:AAPL"
                                && update.timeframe == Timeframe::H1
                                && (update.close - 186.75).abs() < 1e-6
                                && (update.volume - 2600.0).abs() < 1e-6 =>
                        {
                            saw_updated_candle = true;
                        }
                        _ => {}
                    }
                }
                last_acked = frame.sequence;
                let _ = manager.ack_live("main", &token_aapl, last_acked);
            }
        }
        if saw_delayed && saw_updated_candle {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(saw_delayed, "expected Delayed status after intraday ack");
    assert!(
        saw_updated_candle,
        "expected aggregated 1H Forming Candle from updatedBar"
    );

    // Second window subscribes to TSLA 1H -> receives isolated Stale from 405 without breaking AAPL
    let frames_tsla = Arc::new(Mutex::new(Vec::new()));
    let token_tsla = LiveToken {
        id: "sub-tsla".to_string(),
        generation: 1,
    };
    manager
        .subscribe_live(
            "secondary",
            token_tsla.clone(),
            "NASDAQ:TSLA",
            "1H",
            Box::new(CollectingFrameSender {
                frames: Arc::clone(&frames_tsla),
            }),
        )
        .await
        .unwrap();

    let mut tsla_acked = 0u64;
    let mut saw_tsla_stale = false;
    for _ in 0..40 {
        let current_frames = frames_tsla.lock().unwrap().clone();
        for frame in current_frames {
            if frame.sequence > tsla_acked {
                for record in &frame.records {
                    if matches!(
                        record,
                        LiveRecord::Status {
                            status: ConnectionStatus::Stale
                        }
                    ) {
                        saw_tsla_stale = true;
                    }
                }
                tsla_acked = frame.sequence;
                let _ = manager.ack_live("secondary", &token_tsla, tsla_acked);
            }
        }
        if saw_tsla_stale {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        saw_tsla_stale,
        "expected isolated Stale on TSLA 405 rejection"
    );

    manager.on_app_exit();
    hub.shutdown();
    server_task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn counts_authenticated_reconnects_closing_before_confirmation_as_failures_and_cancels_on_final_leave()
 {
    let (hub, transport) = spawn_hub(AlpacaFeed::DelayedSip);
    let sink = RecordingSink::new();
    let guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    transport.socket(0).close().await;
    advance(Duration::from_secs(1)).await;
    settle().await;

    for (index, delay_ms) in [2_000u64, 4_000, 8_000].iter().enumerate() {
        let ws = transport.socket(index + 1);
        ws.authenticate().await;
        ws.close().await;
        advance(Duration::from_millis(*delay_ms - 1)).await;
        settle().await;
        assert_eq!(transport.count(), index + 2);
        advance(Duration::from_millis(1)).await;
        settle().await;
        assert_eq!(transport.count(), index + 3);
    }
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Stale));

    // Final subscriber leaves while socket 4 has an in-flight subscription -> closes cleanly with no reconnects
    let ws4 = transport.socket(4);
    ws4.authenticate().await;
    drop(guard);
    settle().await;
    advance(Duration::from_secs(5)).await;
    settle().await;
    assert!(ws4.is_closed());

    advance(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(transport.count(), 5);
}

#[tokio::test]
async fn routing_live_source_routes_stocks_to_alpaca_and_crypto_to_fallback() {
    use crate::live::{DeterministicLiveSource, RoutingLiveSource};

    let (alpaca_hub, transport) = spawn_hub(AlpacaFeed::Sip);
    let fallback = Arc::new(DeterministicLiveSource::default());
    let router = RoutingLiveSource::new(Arc::new(alpaca_hub.clone()), fallback.clone());

    let crypto_sink = RecordingSink::new();
    let _crypto_guard = router
        .attach(
            "KRAKEN:BTC/USD",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&crypto_sink) as _),
        )
        .await
        .unwrap();
    assert_eq!(fallback.active_handles(), 1);
    assert_eq!(transport.count(), 0);

    let stock_sink = RecordingSink::new();
    let _stock_guard = router
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&stock_sink) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(fallback.active_handles(), 1);
    assert_eq!(transport.count(), 1);

    alpaca_hub.shutdown();
}

#[tokio::test(start_paused = true)]
async fn daily_bars_confirmed_readiness_aggregates_1d_1w_1m_replays_within_grace_and_shares_rejection()
 {
    let (hub, transport) = spawn_hub(AlpacaFeed::Sip);

    let d1_sink = RecordingSink::new();
    let w1_sink = RecordingSink::new();
    let m1_sink = RecordingSink::new();
    let d1_guard = hub
        .attach(
            "ARCA:SPY",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&d1_sink) as _),
        )
        .await
        .unwrap();
    let w1_guard = hub
        .attach(
            "ARCA:SPY",
            Timeframe::W1,
            LiveRecordSink::new(Arc::downgrade(&w1_sink) as _),
        )
        .await
        .unwrap();
    let m1_guard = hub
        .attach(
            "ARCA:SPY",
            Timeframe::M1,
            LiveRecordSink::new(Arc::downgrade(&m1_sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    assert_eq!(ws.url, "wss://stream.data.alpaca.markets/v2/sip");
    ws.authenticate().await;

    // Only one shared dailyBars subscription for 1D, 1W, 1M
    assert_eq!(
        ws.sent_messages(),
        vec![
            json!({ "action": "auth", "key": "PK_KEY", "secret": "SECRET_KEY" }),
            json!({ "action": "subscribe", "dailyBars": ["SPY"] }),
        ]
    );
    assert_eq!(d1_sink.statuses(), vec![ConnectionStatus::Reconnecting]);

    // Confirm dailyBars -> all three timeframes transition to Live (sip)
    ws.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["SPY"] }]),
    )
    .await;
    assert_eq!(d1_sink.statuses().last(), Some(&ConnectionStatus::Live));
    assert_eq!(w1_sink.statuses().last(), Some(&ConnectionStatus::Live));
    assert_eq!(m1_sink.statuses().last(), Some(&ConnectionStatus::Live));

    // Push dailyBar on Tuesday 2025-01-21 (EST) -> updates 1D, 1W (Mon 2025-01-20 05:00Z), 1M (Jan 1 00:00Z)
    ws.send_payload(json!([{
        "T": "d",
        "S": "SPY",
        "o": 500.0,
        "h": 508.0,
        "l": 498.0,
        "c": 507.0,
        "v": 250_000.0,
        "t": "2025-01-21T05:00:00Z"
    }]))
    .await;

    assert_eq!(
        d1_sink.updates().last().unwrap().open_time,
        parse_rfc3339_to_unix_seconds("2025-01-21T05:00:00Z").unwrap()
    );
    assert_eq!(
        w1_sink.updates().last().unwrap().open_time,
        parse_rfc3339_to_unix_seconds("2025-01-20T05:00:00Z").unwrap()
    );
    assert_eq!(
        m1_sink.updates().last().unwrap().open_time,
        parse_rfc3339_to_unix_seconds("2025-01-01T00:00:00Z").unwrap()
    );

    // Drop 1W subscriber and re-subscribe within 5s grace -> replays latest weekly Forming Candle without unsubscribing
    drop(w1_guard);
    settle().await;
    advance(Duration::from_secs(4)).await;
    settle().await;

    let w1_returning = RecordingSink::new();
    let _w1_guard2 = hub
        .attach(
            "ARCA:SPY",
            Timeframe::W1,
            LiveRecordSink::new(Arc::downgrade(&w1_returning) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(w1_returning.statuses(), vec![ConnectionStatus::Live]);
    assert_eq!(w1_returning.updates().len(), 1);
    assert_eq!(w1_returning.updates()[0].close, 507.0);

    // Subscribe rejected daily Ticker (TSLA) on 1D -> late 1W & 1M joiners inherit Stale without resending
    let tsla_1d = RecordingSink::new();
    let _tsla_1d_guard = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&tsla_1d) as _),
        )
        .await
        .unwrap();
    settle().await;
    ws.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert_eq!(tsla_1d.statuses().last(), Some(&ConnectionStatus::Stale));

    let sent_before_late = ws.sent_messages().len();
    let tsla_1m = RecordingSink::new();
    let _tsla_1m_guard = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::M1,
            LiveRecordSink::new(Arc::downgrade(&tsla_1m) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(tsla_1m.statuses(), vec![ConnectionStatus::Stale]);
    assert_eq!(ws.sent_messages().len(), sent_before_late);

    drop(d1_guard);
    drop(m1_guard);
}

#[tokio::test(start_paused = true)]
async fn counts_ticker_once_across_both_feeds_and_acknowledges_all_idle_removals_before_replacement()
 {
    let clock = FakeMarketClock::open(TEST_START_MS + 3_600_000);
    let (hub, transport, _, _) = spawn_hub_with(AlpacaFeed::DelayedSip, 1, clock);

    let aapl_1h = RecordingSink::new();
    let aapl_1d = RecordingSink::new();
    let guard_1h = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&aapl_1h) as _),
        )
        .await
        .unwrap();
    let guard_1d = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&aapl_1d) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": ["AAPL"] }]),
    )
    .await;
    assert_eq!(aapl_1h.statuses().last(), Some(&ConnectionStatus::Delayed));
    assert_eq!(aapl_1d.statuses().last(), Some(&ConnectionStatus::Delayed));

    // Only 1H becomes idle; 1D is still active -> AAPL cannot be evicted
    drop(guard_1h);
    settle().await;

    let tsla_1h = RecordingSink::new();
    let _guard_tsla = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&tsla_1h) as _),
        )
        .await
        .unwrap();
    settle().await;

    // Active-capacity rejection remains provider-authoritative
    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "subscribe", "bars": ["TSLA"], "updatedBars": ["TSLA"] }))
    );
    ws.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert_eq!(tsla_1h.statuses().last(), Some(&ConnectionStatus::Stale));
    assert_eq!(aapl_1d.statuses().last(), Some(&ConnectionStatus::Delayed));

    // Now 1D also becomes idle -> AAPL is fully idle across both feeds and eligible for eviction
    drop(guard_1d);
    settle().await;

    let nvda_1d = RecordingSink::new();
    let _guard_nvda = hub
        .attach(
            "NASDAQ:NVDA",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&nvda_1d) as _),
        )
        .await
        .unwrap();
    settle().await;

    // Must unsubscribe AAPL intraday first and wait for ack
    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "unsubscribe", "bars": ["AAPL"], "updatedBars": ["AAPL"] }))
    );
    ws.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["AAPL"] }]),
    )
    .await;

    // Then unsubscribe AAPL daily and wait for ack
    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "unsubscribe", "dailyBars": ["AAPL"] }))
    );
    ws.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": [] }]),
    )
    .await;

    // Only after both removals are acknowledged does NVDA subscribe
    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "subscribe", "dailyBars": ["NVDA"] }))
    );
    ws.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["NVDA"] }]),
    )
    .await;

    advance(Duration::from_secs(10)).await;
    settle().await;
    assert_eq!(nvda_1d.statuses().last(), Some(&ConnectionStatus::Delayed));
    assert_eq!(tsla_1h.statuses().last(), Some(&ConnectionStatus::Stale));
}

#[tokio::test(start_paused = true)]
async fn evicts_oldest_fully_idle_ticker_first_at_capacity() {
    let clock = FakeMarketClock::open(TEST_START_MS + 3_600_000);
    let (hub, transport, _, _) = spawn_hub_with(AlpacaFeed::DelayedSip, 2, clock);

    let aapl = RecordingSink::new();
    let msft = RecordingSink::new();
    let guard_aapl = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&aapl) as _),
        )
        .await
        .unwrap();
    let guard_msft = hub
        .attach(
            "NASDAQ:MSFT",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&msft) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": ["MSFT"] }]),
    )
    .await;

    // MSFT goes idle first, then AAPL goes idle second -> MSFT is the oldest fully idle Ticker
    drop(guard_msft);
    settle().await;
    advance(Duration::from_secs(1)).await;
    drop(guard_aapl);
    settle().await;

    let nvda = RecordingSink::new();
    let _guard_nvda = hub
        .attach(
            "NASDAQ:NVDA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&nvda) as _),
        )
        .await
        .unwrap();
    settle().await;

    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "unsubscribe", "dailyBars": ["MSFT"] }))
    );
    ws.send_payload(
        json!([{ "T": "subscription", "bars": ["AAPL"], "updatedBars": ["AAPL"], "dailyBars": [] }]),
    )
    .await;
    assert_eq!(
        ws.sent_messages().last(),
        Some(&json!({ "action": "subscribe", "bars": ["NVDA"], "updatedBars": ["NVDA"] }))
    );
}

#[tokio::test(start_paused = true)]
async fn emits_market_closed_without_opening_socket_and_cancels_work_on_close_then_reopens() {
    // 1. Initial subscribe while market is closed -> emits MarketClosed immediately, 0 sockets opened
    let closed_clock = FakeMarketClock::closed(TEST_START_MS + 60_000);
    let (closed_hub, closed_transport, _, _) =
        spawn_hub_with(AlpacaFeed::DelayedSip, 30, closed_clock);
    let closed_sink = RecordingSink::new();
    let _closed_guard = closed_hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&closed_sink) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(closed_sink.statuses(), vec![ConnectionStatus::MarketClosed]);
    assert_eq!(closed_transport.count(), 0);

    // 2. Open -> Closed cancels rejected + pending feeds & ack deadlines, then Closed -> Open retries both
    let clock = FakeMarketClock::open(TEST_START_MS + 2_000);
    let (hub, transport, clock, now_ms) = spawn_hub_with(AlpacaFeed::DelayedSip, 30, clock);

    let rejected_sink = RecordingSink::new();
    let pending_sink = RecordingSink::new();
    let _g1 = hub
        .attach(
            "NASDAQ:TSLA",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&rejected_sink) as _),
        )
        .await
        .unwrap();
    let _g2 = hub
        .attach(
            "NASDAQ:MSFT",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&pending_sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws0 = transport.socket(0);
    ws0.authenticate().await;
    // TSLA is rejected (405); MSFT dailyBars is now in-flight with 10s ack deadline
    ws0.send_payload(json!([{ "T": "error", "code": 405, "msg": "symbol limit exceeded" }]))
        .await;
    assert_eq!(
        rejected_sink.statuses().last(),
        Some(&ConnectionStatus::Stale)
    );
    assert_eq!(
        pending_sink.statuses().last(),
        Some(&ConnectionStatus::Reconnecting)
    );

    // Market closes at +2s
    clock.set_snapshot(false, TEST_START_MS + 4_000, TEST_START_MS + 27_400_000);
    now_ms.store(TEST_START_MS + 2_000, Ordering::SeqCst);
    advance(Duration::from_secs(2)).await;
    settle().await;

    assert!(ws0.is_closed());
    assert_eq!(
        rejected_sink.statuses().last(),
        Some(&ConnectionStatus::MarketClosed)
    );
    assert_eq!(
        pending_sink.statuses().last(),
        Some(&ConnectionStatus::MarketClosed)
    );

    // Late message/close from obsolete socket generation cannot reactivate work while closed
    ws0.send_payload(
        json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["MSFT"] }]),
    )
    .await;
    ws0.close().await;
    assert_eq!(transport.count(), 1);

    // Market reopens at +4s (2s later) -> fresh socket retries BOTH TSLA and MSFT
    clock.set_snapshot(true, TEST_START_MS + 90_000, TEST_START_MS + 64_000);
    now_ms.store(TEST_START_MS + 4_000, Ordering::SeqCst);
    advance(Duration::from_secs(2)).await;
    settle().await;

    assert_eq!(transport.count(), 2);
    let ws1 = transport.socket(1);
    ws1.authenticate().await;
    ws1.send_payload(
        json!([{ "T": "subscription", "bars": ["TSLA"], "updatedBars": ["TSLA"], "dailyBars": [] }]),
    )
    .await;
    ws1.send_payload(
        json!([{ "T": "subscription", "bars": ["TSLA"], "updatedBars": ["TSLA"], "dailyBars": ["MSFT"] }]),
    )
    .await;

    // Advance past old 10s ack deadline to confirm it was cancelled cleanly
    advance(Duration::from_secs(10)).await;
    settle().await;
    assert_eq!(
        rejected_sink.statuses().last(),
        Some(&ConnectionStatus::Delayed)
    );
    assert_eq!(
        pending_sink.statuses().last(),
        Some(&ConnectionStatus::Delayed)
    );
    assert_eq!(transport.count(), 2);
    assert!(!ws1.is_closed());
}

#[tokio::test(start_paused = true)]
async fn cancels_ack_deadlines_and_reports_stale_on_clock_failure_without_autonomous_retry() {
    let clock = FakeMarketClock::open(TEST_START_MS + 2_000);
    let (hub, transport, clock, now_ms) = spawn_hub_with(AlpacaFeed::DelayedSip, 30, clock);

    let sink = RecordingSink::new();
    let _guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    // Subscription is in-flight (no ack yet), 10s deadline active

    clock.set_error(AlpacaApiError::ProviderFailure(
        "Clock unavailable".to_string(),
    ));
    now_ms.store(TEST_START_MS + 2_000, Ordering::SeqCst);
    advance(Duration::from_secs(2)).await;
    settle().await;

    assert!(ws.is_closed());
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Stale));
    let calls_at_failure = clock.calls();

    // Advance 60s: no autonomous clock retries and no reconnect sockets opened
    advance(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(clock.calls(), calls_at_failure);
    assert_eq!(transport.count(), 1);
}

#[tokio::test(start_paused = true)]
async fn obsolete_in_flight_clock_response_cannot_reactivate_work_after_channels_leave_or_config_clears()
 {
    let gate = Arc::new(Notify::new());
    let clock = FakeMarketClock::open(TEST_START_MS + 60_000);
    clock.set_gate(Some(Arc::clone(&gate)));
    let (hub, transport, _, _) = spawn_hub_with(AlpacaFeed::DelayedSip, 30, clock);

    let sink = RecordingSink::new();
    let guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;
    assert_eq!(transport.count(), 0);

    // Final subscriber leaves and grace period expires while clock fetch is still in flight
    drop(guard);
    settle().await;
    advance(Duration::from_secs(6)).await;
    settle().await;

    // Release the obsolete in-flight clock response -> must NOT open any socket
    gate.notify_waiters();
    settle().await;
    assert_eq!(transport.count(), 0);
}

#[tokio::test(start_paused = true)]
async fn confirmed_invalidation_drains_queued_pre_invalidation_bars_and_ignores_obsolete_generations()
 {
    let clock = FakeMarketClock::open(TEST_START_MS + 60_000);
    let (hub, transport, _, _) = spawn_hub_with(AlpacaFeed::DelayedSip, 30, clock);

    let sink_1d = RecordingSink::new();
    let _guard_1d = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&sink_1d) as _),
        )
        .await
        .unwrap();
    let sink_1h = RecordingSink::new();
    let _guard_1h = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&sink_1h) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws = transport.socket(0);
    ws.authenticate().await;
    // Acknowledge first serialized feed subscription, then the second so both 1D and 1H are Ready.
    ws.send_payload(json!([{
        "T": "subscription",
        "bars": [],
        "updatedBars": [],
        "dailyBars": ["AAPL"]
    }]))
    .await;
    ws.send_payload(json!([{
        "T": "subscription",
        "bars": ["AAPL"],
        "updatedBars": ["AAPL"],
        "dailyBars": ["AAPL"]
    }]))
    .await;

    // Seed both 1D and 1H with pre-split bars.
    ws.send_payload(json!([
        {
            "T": "d",
            "S": "AAPL",
            "o": 400.0,
            "h": 410.0,
            "l": 395.0,
            "c": 405.0,
            "v": 1000,
            "t": "2025-01-21T05:00:00Z"
        },
        {
            "T": "b",
            "S": "AAPL",
            "o": 400.0,
            "h": 408.0,
            "l": 398.0,
            "c": 404.0,
            "v": 500,
            "t": "2025-01-21T15:00:00Z"
        }
    ]))
    .await;
    assert_eq!(sink_1d.updates().len(), 1);
    assert_eq!(sink_1h.updates().len(), 1);

    // Queue another pre-split 1D bar directly into socket_events_tx WITHOUT settling,
    // then immediately issue confirmed invalidation for generation 2.
    let _ = ws.events_tx.try_send((
        ws.generation,
        SocketEvent::Message(
            json!([{
                "T": "d",
                "S": "AAPL",
                "o": 400.0,
                "h": 415.0,
                "l": 395.0,
                "c": 412.0,
                "v": 1200,
                "t": "2025-01-21T05:00:00Z"
            }])
            .to_string(),
        ),
    ));

    let confirmed = hub
        .invalidate_channel_confirmed("NASDAQ:AAPL", Timeframe::D1, 2)
        .await
        .unwrap();
    assert_eq!(confirmed, 2);

    // A fresh subscriber on 1D must NOT receive pre-invalidation replay (the queued bar was drained before reset).
    let fresh_1d = RecordingSink::new();
    let _fresh_guard_1d = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&fresh_1d) as _),
        )
        .await
        .unwrap();
    assert!(
        fresh_1d.updates().is_empty(),
        "expected no pre-invalidation replay on invalidated 1D channel"
    );

    // Unrelated 1H channel still replays its existing Forming Candle untouched.
    let fresh_1h = RecordingSink::new();
    let _fresh_guard_1h = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::H1,
            LiveRecordSink::new(Arc::downgrade(&fresh_1h) as _),
        )
        .await
        .unwrap();
    assert_eq!(fresh_1h.updates().len(), 1);
    assert_eq!(fresh_1h.updates()[0].close, 404.0);

    // Post-invalidation bar enters the new baseline cleanly.
    ws.send_payload(json!([{
        "T": "d",
        "S": "AAPL",
        "o": 100.0,
        "h": 103.0,
        "l": 99.0,
        "c": 102.0,
        "v": 4000,
        "t": "2025-01-21T05:00:00Z"
    }]))
    .await;
    assert_eq!(fresh_1d.updates().len(), 1);
    assert_eq!(fresh_1d.updates()[0].close, 102.0);

    // An obsolete invalidation generation (1 < 2) must NOT wipe the post-invalidation baseline.
    let obsolete = hub
        .invalidate_channel_confirmed("NASDAQ:AAPL", Timeframe::D1, 1)
        .await
        .unwrap();
    assert_eq!(obsolete, 2);

    let after_obsolete = RecordingSink::new();
    let _after_obsolete_guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&after_obsolete) as _),
        )
        .await
        .unwrap();
    assert_eq!(after_obsolete.updates().len(), 1);
    assert_eq!(after_obsolete.updates()[0].close, 102.0);

    // After hub shutdown, confirmed invalidation returns an error instead of silently succeeding.
    hub.shutdown();
    settle().await;
    let err = hub
        .invalidate_channel_confirmed("NASDAQ:AAPL", Timeframe::D1, 3)
        .await
        .unwrap_err();
    assert_eq!(err.code, IpcErrorCode::ProviderUnavailable);
}

#[tokio::test(start_paused = true)]
async fn config_update_generation_fences_obsolete_settings_and_clears_pre_change_replay() {
    let clock = FakeMarketClock::open(TEST_START_MS + 60_000);
    let (hub, transport, _, _) = spawn_hub_with(AlpacaFeed::DelayedSip, 30, clock);

    let sink = RecordingSink::new();
    let _guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&sink) as _),
        )
        .await
        .unwrap();
    settle().await;

    let ws_old = transport.socket(0);
    assert!(ws_old.url.ends_with("/delayed_sip"));
    ws_old.authenticate().await;
    ws_old
        .send_payload(
            json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["AAPL"] }]),
        )
        .await;
    ws_old
        .send_payload(json!([{
            "T": "d",
            "S": "AAPL",
            "o": 180.0,
            "h": 185.0,
            "l": 179.0,
            "c": 184.0,
            "v": 1000,
            "t": "2025-01-21T05:00:00Z"
        }]))
        .await;
    assert_eq!(sink.updates().len(), 1);
    assert_eq!(sink.statuses().last(), Some(&ConnectionStatus::Delayed));

    // Apply generation 2 (switch feed to IEX) and await confirmation.
    let applied_gen = hub
        .update_config_confirmed(Some(test_config(AlpacaFeed::Iex)), 2)
        .await
        .unwrap();
    assert_eq!(applied_gen, 2);
    assert!(ws_old.is_closed());
    settle().await;

    // Late subscriber attaching after feed change must NOT see old delayed_sip replay snapshot.
    let post_change_sink = RecordingSink::new();
    let _post_guard = hub
        .attach(
            "NASDAQ:AAPL",
            Timeframe::D1,
            LiveRecordSink::new(Arc::downgrade(&post_change_sink) as _),
        )
        .await
        .unwrap();
    assert!(post_change_sink.updates().is_empty());

    let ws_iex = transport.socket(1);
    assert!(ws_iex.url.ends_with("/iex"));
    ws_iex.authenticate().await;
    ws_iex
        .send_payload(
            json!([{ "T": "subscription", "bars": [], "updatedBars": [], "dailyBars": ["AAPL"] }]),
        )
        .await;
    assert_eq!(
        post_change_sink.statuses().last(),
        Some(&ConnectionStatus::Live)
    );

    // An obsolete generation-1 config update MUST be ignored and keep the gen-2 IEX socket open.
    let obsolete_gen = hub
        .update_config_confirmed(Some(test_config(AlpacaFeed::DelayedSip)), 1)
        .await
        .unwrap();
    assert_eq!(obsolete_gen, 2);
    assert!(!ws_iex.is_closed());
    assert_eq!(transport.count(), 2);

    // An obsolete generation-0 startup sync MUST also be ignored and never clobber gen 2.
    let obsolete_startup_gen = hub
        .update_config_confirmed(Some(test_config(AlpacaFeed::DelayedSip)), 0)
        .await
        .unwrap();
    assert_eq!(obsolete_startup_gen, 2);
    assert!(!ws_iex.is_closed());
    assert_eq!(transport.count(), 2);

    // A stale bar arriving on the closed gen-1 socket is ignored.
    ws_old
        .send_payload(json!([{
            "T": "d",
            "S": "AAPL",
            "o": 180.0,
            "h": 999.0,
            "l": 179.0,
            "c": 999.0,
            "v": 9999,
            "t": "2025-01-21T05:00:00Z"
        }]))
        .await;
    assert!(post_change_sink.updates().is_empty());
}
