use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};

use crate::ipc::IpcError;
use crate::market::{Timeframe, parse_instrument_id};
use crate::providers::alpaca::is_alpaca_instrument;

use super::types::{ConnectionStatus, LiveOhlcUpdate, LiveRecord, LiveVolumeMode};

pub type AttachFuture<'a> =
    Pin<Box<dyn Future<Output = Result<LiveSubscriptionGuard, IpcError>> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushResult {
    Accepted,
    Overflow,
    InvalidRecord,
    Closed,
}

/// Internal target implemented by a live subscription for bounded record delivery.
pub trait LiveSinkTarget: Send + Sync {
    fn push_record(&self, record: LiveRecord) -> PushResult;
}

/// Bounded sink passed to a `LiveSource` on attachment.
///
/// Holds only a `Weak` reference so a source cannot keep a subscription's
/// `Channel` or buffers alive after teardown.
#[derive(Clone)]
pub struct LiveRecordSink {
    target: Weak<dyn LiveSinkTarget>,
}

impl std::fmt::Debug for LiveRecordSink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LiveRecordSink")
            .field("alive", &(self.target.strong_count() > 0))
            .finish()
    }
}

impl LiveRecordSink {
    pub fn new(target: Weak<dyn LiveSinkTarget>) -> Self {
        Self { target }
    }

    pub fn push(&self, record: LiveRecord) -> PushResult {
        let Some(target) = self.target.upgrade() else {
            return PushResult::Closed;
        };
        target.push_record(record)
    }

    pub fn is_closed(&self) -> bool {
        self.target.strong_count() == 0
    }
}

struct LiveGuardInner {
    released: AtomicBool,
    on_release: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

/// Idempotent RAII guard representing an acquired upstream live hub handle.
///
/// Calling `release()` multiple times or dropping the guard always executes
/// the release callback at most once.
#[derive(Clone)]
pub struct LiveSubscriptionGuard {
    inner: Arc<LiveGuardInner>,
}

impl std::fmt::Debug for LiveSubscriptionGuard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LiveSubscriptionGuard")
            .field("released", &self.is_released())
            .finish()
    }
}

impl LiveSubscriptionGuard {
    pub fn new(on_release: impl FnOnce() + Send + 'static) -> Self {
        Self {
            inner: Arc::new(LiveGuardInner {
                released: AtomicBool::new(false),
                on_release: Mutex::new(Some(Box::new(on_release))),
            }),
        }
    }

    pub fn noop() -> Self {
        Self::new(|| {})
    }

    pub fn is_released(&self) -> bool {
        self.inner.released.load(Ordering::Acquire)
    }

    pub fn release(&self) {
        if !self.inner.released.swap(true, Ordering::AcqRel) {
            let callback = self
                .inner
                .on_release
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            if let Some(cb) = callback {
                cb();
            }
        }
    }
}

impl Drop for LiveSubscriptionGuard {
    fn drop(&mut self) {
        // Release when the last clone is dropped.
        if Arc::strong_count(&self.inner) == 1 {
            self.release();
        }
    }
}

/// Abstraction over live market-data providers (Kraken/Alpaca hubs or deterministic sources).
pub trait LiveSource: Send + Sync {
    fn attach<'a>(
        &'a self,
        instrument: &'a str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> AttachFuture<'a>;
}

/// Deterministic in-memory live source used to exercise real acknowledged IPC
/// before provider WebSocket hubs are wired (and in deterministic tests).
#[derive(Debug)]
pub struct DeterministicLiveSource {
    initial_status: ConnectionStatus,
    emit_initial_ohlc: bool,
    active_handles: Arc<AtomicUsize>,
    released_handles: Arc<AtomicUsize>,
}

impl Default for DeterministicLiveSource {
    fn default() -> Self {
        Self {
            initial_status: ConnectionStatus::Live,
            emit_initial_ohlc: true,
            active_handles: Arc::new(AtomicUsize::new(0)),
            released_handles: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl DeterministicLiveSource {
    pub fn new(initial_status: ConnectionStatus, emit_initial_ohlc: bool) -> Self {
        Self {
            initial_status,
            emit_initial_ohlc,
            active_handles: Arc::new(AtomicUsize::new(0)),
            released_handles: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn active_handles(&self) -> usize {
        self.active_handles.load(Ordering::Acquire)
    }

    pub fn released_handles(&self) -> usize {
        self.released_handles.load(Ordering::Acquire)
    }
}

impl LiveSource for DeterministicLiveSource {
    fn attach<'a>(
        &'a self,
        instrument: &'a str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> AttachFuture<'a> {
        let initial_status = self.initial_status;
        let emit_initial_ohlc = self.emit_initial_ohlc;
        let active_handles = Arc::clone(&self.active_handles);
        let released_handles = Arc::clone(&self.released_handles);
        let instrument = instrument.to_string();

        Box::pin(async move {
            active_handles.fetch_add(1, Ordering::AcqRel);
            let active_for_drop = Arc::clone(&active_handles);
            let released_for_drop = Arc::clone(&released_handles);
            let guard = LiveSubscriptionGuard::new(move || {
                active_for_drop.fetch_sub(1, Ordering::AcqRel);
                released_for_drop.fetch_add(1, Ordering::AcqRel);
            });

            let _ = sink.push(LiveRecord::Status {
                status: initial_status,
            });

            if emit_initial_ohlc {
                let volume_mode = if timeframe == Timeframe::M1 && instrument.starts_with("KRAKEN:")
                {
                    LiveVolumeMode::Daily
                } else {
                    LiveVolumeMode::Total
                };
                let _ = sink.push(LiveRecord::Ohlc {
                    update: LiveOhlcUpdate {
                        instrument,
                        timeframe,
                        volume_mode,
                        open_time: 1_704_067_200,
                        open: 42_000.0,
                        high: 42_500.0,
                        low: 41_800.0,
                        close: 42_250.0,
                        volume: 12.5,
                        partial_volume: None,
                    },
                });
            }

            Ok(guard)
        })
    }
}

/// Routes live subscriptions to the Alpaca hub for Stock instruments and a fallback source otherwise.
pub struct RoutingLiveSource {
    alpaca: Arc<dyn LiveSource>,
    fallback: Arc<dyn LiveSource>,
}

impl std::fmt::Debug for RoutingLiveSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RoutingLiveSource").finish_non_exhaustive()
    }
}

impl RoutingLiveSource {
    pub fn new(alpaca: Arc<dyn LiveSource>, fallback: Arc<dyn LiveSource>) -> Self {
        Self { alpaca, fallback }
    }
}

impl LiveSource for RoutingLiveSource {
    fn attach<'a>(
        &'a self,
        instrument: &'a str,
        timeframe: Timeframe,
        sink: LiveRecordSink,
    ) -> AttachFuture<'a> {
        let is_alpaca = parse_instrument_id(instrument).is_some_and(|p| is_alpaca_instrument(&p));
        if is_alpaca {
            self.alpaca.attach(instrument, timeframe, sink)
        } else {
            self.fallback.attach(instrument, timeframe, sink)
        }
    }
}
