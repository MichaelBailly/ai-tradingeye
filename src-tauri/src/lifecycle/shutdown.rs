use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio::time::{Instant, timeout_at};

use crate::ipc::{IpcError, IpcErrorCode};
use crate::persistence::DatabaseWorker;

pub const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShutdownBlockReason {
    Timeout,
    WriteFailure,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PrepareShutdownResult {
    Ready,
    Blocked {
        reason: ShutdownBlockReason,
        message: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrackedWriteKind {
    Drawing,
    DrawingTemplate,
    Preferences,
    ProviderSettings,
}

fn is_blocking_write_error(code: IpcErrorCode) -> bool {
    matches!(code, IpcErrorCode::StorageFailure | IpcErrorCode::Internal)
}

#[derive(Debug, Default)]
struct ShutdownState {
    next_write_id: u64,
    in_flight: HashMap<u64, TrackedWriteKind>,
    active_prepare_count: usize,
    watched_write_ids: HashSet<u64>,
    observed_write_failure: Option<String>,
}

/// Coordinates backend write tracking and bounded draining for `prepare_shutdown`.
///
/// Guarantees:
/// - Never replays or retries uncertain mutations.
/// - Never destroys windows or permanently disables subsequent activity when close is cancelled.
/// - Cancellation-safe: dropping a `WriteGuard` or cancelling `prepare_shutdown` leaves clean state.
#[derive(Debug, Default)]
pub struct ShutdownCoordinator {
    state: Mutex<ShutdownState>,
    notify_idle: Notify,
    #[cfg(feature = "e2e")]
    e2e_gate: e2e_gate::E2eWriteGate,
}

impl ShutdownCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn in_flight_count(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .in_flight
            .len()
    }

    pub fn begin_write(self: &Arc<Self>, kind: TrackedWriteKind) -> WriteGuard {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.next_write_id = guard.next_write_id.saturating_add(1);
        let id = guard.next_write_id;
        guard.in_flight.insert(id, kind);
        if guard.active_prepare_count > 0 {
            guard.watched_write_ids.insert(id);
        }
        WriteGuard {
            coordinator: Arc::clone(self),
            id,
            completed: false,
        }
    }

    pub async fn track_write<T, Fut>(
        self: &Arc<Self>,
        kind: TrackedWriteKind,
        fut: Fut,
    ) -> Result<T, IpcError>
    where
        Fut: std::future::Future<Output = Result<T, IpcError>>,
    {
        let guard = self.begin_write(kind);
        #[cfg(feature = "e2e")]
        let result = match self.e2e_gate.check().await {
            Ok(()) => fut.await,
            Err(err) => Err(err),
        };
        #[cfg(not(feature = "e2e"))]
        let result = fut.await;
        guard.finish(&result);
        result
    }

    #[cfg(feature = "e2e")]
    pub fn e2e_gate(&self) -> &e2e_gate::E2eWriteGate {
        &self.e2e_gate
    }

    fn complete_write(&self, id: u64, failure_message: Option<String>) {
        let should_notify = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.in_flight.remove(&id);
            let was_watched = state.watched_write_ids.remove(&id);
            if was_watched
                && let Some(message) = failure_message
                && state.observed_write_failure.is_none()
            {
                state.observed_write_failure = Some(message);
            }
            state.in_flight.is_empty()
        };

        if should_notify {
            self.notify_idle.notify_waiters();
        }
    }

    /// Awaits all currently tracked backend writes (and optional SQLite worker barrier) within
    /// `timeout`. Repeated calls observe existing outstanding work without replaying mutations.
    pub async fn prepare_shutdown(
        self: &Arc<Self>,
        db_barrier: Option<&DatabaseWorker>,
        timeout: Duration,
    ) -> PrepareShutdownResult {
        let deadline = Instant::now() + timeout;

        {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.active_prepare_count = state.active_prepare_count.saturating_add(1);
            let active_ids: Vec<u64> = state.in_flight.keys().copied().collect();
            for id in active_ids {
                state.watched_write_ids.insert(id);
            }
        }

        let _prepare_guard = PrepareGuard {
            coordinator: Arc::clone(self),
        };

        loop {
            let notified = self.notify_idle.notified();
            let is_empty = {
                let state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                state.in_flight.is_empty()
            };
            if is_empty {
                break;
            }
            if timeout_at(deadline, notified).await.is_err() {
                return PrepareShutdownResult::Blocked {
                    reason: ShutdownBlockReason::Timeout,
                    message: "Pending writes did not finish within the five-second shutdown limit."
                        .to_string(),
                };
            }
        }

        let observed_failure = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.observed_write_failure.take()
        };
        if let Some(message) = observed_failure {
            return PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::WriteFailure,
                message,
            };
        }

        if let Some(db) = db_barrier {
            match timeout_at(deadline, db.execute(|_| Ok(()))).await {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    return PrepareShutdownResult::Blocked {
                        reason: ShutdownBlockReason::WriteFailure,
                        message: err.sanitized_message(),
                    };
                }
                Err(_) => {
                    return PrepareShutdownResult::Blocked {
                        reason: ShutdownBlockReason::Timeout,
                        message:
                            "Local database did not finish pending work within the five-second shutdown limit."
                                .to_string(),
                    };
                }
            }
        }

        PrepareShutdownResult::Ready
    }
}

pub struct WriteGuard {
    coordinator: Arc<ShutdownCoordinator>,
    id: u64,
    completed: bool,
}

impl WriteGuard {
    pub fn finish<T>(mut self, result: &Result<T, IpcError>) {
        self.completed = true;
        let failure = match result {
            Ok(_) => None,
            Err(err) if is_blocking_write_error(err.code) => Some(err.message.clone()),
            Err(_) => None,
        };
        self.coordinator.complete_write(self.id, failure);
    }
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        if !self.completed {
            self.coordinator.complete_write(self.id, None);
        }
    }
}

struct PrepareGuard {
    coordinator: Arc<ShutdownCoordinator>,
}

impl Drop for PrepareGuard {
    fn drop(&mut self) {
        let mut state = self
            .coordinator
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.active_prepare_count = state.active_prepare_count.saturating_sub(1);
    }
}

#[cfg(feature = "e2e")]
pub mod e2e_gate {
    use std::sync::Mutex;
    use tokio::sync::Notify;

    #[derive(Debug, Default)]
    struct GateState {
        hold_writes: bool,
        fail_next_write: Option<String>,
        held_count: usize,
    }

    /// Strictly E2E-only write gate allowing deterministic native testing of
    /// guarded-close timeout, failure, Retry, Cancel Close, and Quit Anyway.
    #[derive(Debug, Default)]
    pub struct E2eWriteGate {
        state: Mutex<GateState>,
        notify: Notify,
    }

    impl E2eWriteGate {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn set_hold_writes(&self, hold: bool) {
            {
                let mut state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                state.hold_writes = hold;
            }
            if !hold {
                self.notify.notify_waiters();
            }
        }

        pub fn set_fail_next_write(&self, message: Option<String>) {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.fail_next_write = message;
        }

        pub fn held_count(&self) -> usize {
            self.state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .held_count
        }

        pub async fn check(&self) -> Result<(), crate::ipc::IpcError> {
            loop {
                let notified = self.notify.notified();
                let should_hold = {
                    let mut state = self
                        .state
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if state.hold_writes {
                        state.held_count = state.held_count.saturating_add(1);
                        true
                    } else {
                        false
                    }
                };
                if !should_hold {
                    break;
                }
                notified.await;
                let mut state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                state.held_count = state.held_count.saturating_sub(1);
            }

            let fail_message = {
                let mut state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                state.fail_next_write.take()
            };
            if let Some(message) = fail_message {
                return Err(crate::ipc::IpcError::storage_failure(message));
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use tokio::sync::oneshot;

    #[test]
    fn serializes_prepare_shutdown_result_matching_ipc_contract() {
        assert_eq!(
            serde_json::to_string(&PrepareShutdownResult::Ready).unwrap(),
            r#"{"state":"ready"}"#
        );
        assert_eq!(
            serde_json::to_string(&PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::Timeout,
                message: "Timed out".to_string(),
            })
            .unwrap(),
            r#"{"state":"blocked","reason":"timeout","message":"Timed out"}"#
        );
        assert_eq!(
            serde_json::to_string(&PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::WriteFailure,
                message: "Disk full".to_string(),
            })
            .unwrap(),
            r#"{"state":"blocked","reason":"write_failure","message":"Disk full"}"#
        );
    }

    #[tokio::test]
    async fn prepare_shutdown_returns_ready_immediately_when_no_writes_are_in_flight() {
        let dir = tempdir().unwrap();
        let db = DatabaseWorker::open(dir.path()).unwrap();
        let coordinator = Arc::new(ShutdownCoordinator::new());

        let result = coordinator
            .prepare_shutdown(Some(&db), Duration::from_secs(1))
            .await;

        assert_eq!(result, PrepareShutdownResult::Ready);
    }

    #[tokio::test]
    async fn prepare_shutdown_drains_in_flight_writes_before_returning_ready() {
        let coordinator = Arc::new(ShutdownCoordinator::new());
        let (release_tx, release_rx) = oneshot::channel::<()>();

        let coord_for_write = Arc::clone(&coordinator);
        let write_task = tokio::spawn(async move {
            coord_for_write
                .track_write(TrackedWriteKind::Drawing, async move {
                    let _ = release_rx.await;
                    Ok(())
                })
                .await
        });

        tokio::task::yield_now().await;
        assert_eq!(coordinator.in_flight_count(), 1);

        let coord_for_shutdown = Arc::clone(&coordinator);
        let shutdown_task = tokio::spawn(async move {
            coord_for_shutdown
                .prepare_shutdown(None, Duration::from_secs(2))
                .await
        });

        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!shutdown_task.is_finished());

        let _ = release_tx.send(());
        let _ = write_task.await.unwrap();
        let result = shutdown_task.await.unwrap();
        assert_eq!(result, PrepareShutdownResult::Ready);
        assert_eq!(coordinator.in_flight_count(), 0);
    }

    #[tokio::test]
    async fn prepare_shutdown_returns_timeout_and_retry_observes_existing_write_without_replaying()
    {
        let coordinator = Arc::new(ShutdownCoordinator::new());
        let (release_tx, release_rx) = oneshot::channel::<()>();

        let coord_for_write = Arc::clone(&coordinator);
        let write_task = tokio::spawn(async move {
            coord_for_write
                .track_write(TrackedWriteKind::Preferences, async move {
                    let _ = release_rx.await;
                    Ok(())
                })
                .await
        });

        tokio::task::yield_now().await;

        // First attempt times out while write is still in flight.
        let first = coordinator
            .prepare_shutdown(None, Duration::from_millis(30))
            .await;
        assert!(matches!(
            first,
            PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::Timeout,
                ..
            }
        ));
        assert_eq!(coordinator.in_flight_count(), 1);

        // Existing write finishes after the first timeout.
        let _ = release_tx.send(());
        let _ = write_task.await.unwrap();

        // Retry observes that the existing write finished cleanly.
        let second = coordinator
            .prepare_shutdown(None, Duration::from_millis(100))
            .await;
        assert_eq!(second, PrepareShutdownResult::Ready);
    }

    #[tokio::test]
    async fn prepare_shutdown_reports_write_failure_if_observed_write_fails_during_or_after_timeout()
     {
        let coordinator = Arc::new(ShutdownCoordinator::new());
        let (release_tx, release_rx) = oneshot::channel::<()>();

        let coord_for_write = Arc::clone(&coordinator);
        let write_task = tokio::spawn(async move {
            coord_for_write
                .track_write(TrackedWriteKind::DrawingTemplate, async move {
                    let _ = release_rx.await;
                    Err::<(), IpcError>(IpcError::storage_failure("Disk write failed."))
                })
                .await
        });

        tokio::task::yield_now().await;

        // First attempt times out.
        let first = coordinator
            .prepare_shutdown(None, Duration::from_millis(30))
            .await;
        assert!(matches!(
            first,
            PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::Timeout,
                ..
            }
        ));

        // The previously timed-out write fails before Retry.
        let _ = release_tx.send(());
        let _ = write_task.await.unwrap();

        // Retry observes the write failure instead of falsely succeeding.
        let second = coordinator
            .prepare_shutdown(None, Duration::from_millis(100))
            .await;
        assert_eq!(
            second,
            PrepareShutdownResult::Blocked {
                reason: ShutdownBlockReason::WriteFailure,
                message: "Disk write failed.".to_string(),
            }
        );

        // Subsequent preparation after failure was reported/cancelled is clean.
        let third = coordinator
            .prepare_shutdown(None, Duration::from_millis(100))
            .await;
        assert_eq!(third, PrepareShutdownResult::Ready);
    }

    #[tokio::test]
    async fn domain_validation_errors_do_not_block_shutdown() {
        let coordinator = Arc::new(ShutdownCoordinator::new());
        let (release_tx, release_rx) = oneshot::channel::<()>();

        let coord_for_write = Arc::clone(&coordinator);
        let write_task = tokio::spawn(async move {
            coord_for_write
                .track_write(TrackedWriteKind::DrawingTemplate, async move {
                    let _ = release_rx.await;
                    Err::<(), IpcError>(IpcError::new(
                        IpcErrorCode::TemplateNameConflict,
                        "Template name already exists.",
                    ))
                })
                .await
        });

        tokio::task::yield_now().await;
        let coord_for_shutdown = Arc::clone(&coordinator);
        let shutdown_task = tokio::spawn(async move {
            coord_for_shutdown
                .prepare_shutdown(None, Duration::from_secs(1))
                .await
        });

        let _ = release_tx.send(());
        let _ = write_task.await.unwrap();
        assert_eq!(shutdown_task.await.unwrap(), PrepareShutdownResult::Ready);
    }

    #[tokio::test]
    async fn dropping_write_guard_is_cancellation_safe() {
        let coordinator = Arc::new(ShutdownCoordinator::new());
        {
            let _guard = coordinator.begin_write(TrackedWriteKind::ProviderSettings);
            assert_eq!(coordinator.in_flight_count(), 1);
        }
        assert_eq!(coordinator.in_flight_count(), 0);
        assert_eq!(
            coordinator
                .prepare_shutdown(None, Duration::from_millis(50))
                .await,
            PrepareShutdownResult::Ready
        );
    }
}
