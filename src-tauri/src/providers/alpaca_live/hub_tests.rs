use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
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
use crate::providers::alpaca::parse_rfc3339_to_unix_seconds;

use super::{
    AlpacaLiveHub, AlpacaLiveHubOptions, AlpacaWsTransport, SocketEvent, SocketHandle,
    TungsteniteAlpacaTransport,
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

fn test_config(feed: AlpacaFeed) -> AlpacaRuntimeConfig {
    AlpacaRuntimeConfig {
        key_id: "PK_KEY".to_string(),
        secret_key: "SECRET_KEY".to_string(),
        feed,
        paper: true,
    }
}

fn spawn_hub(feed: AlpacaFeed) -> (AlpacaLiveHub, Arc<FakeWsTransport>) {
    let transport = FakeWsTransport::new();
    let hub = AlpacaLiveHub::spawn(AlpacaLiveHubOptions {
        initial_config: Some(test_config(feed)),
        transport: transport.clone(),
        ..Default::default()
    });
    (hub, transport)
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
    let hub = AlpacaLiveHub::spawn(AlpacaLiveHubOptions {
        initial_config: None,
        transport: transport.clone(),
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
