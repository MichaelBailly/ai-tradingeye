use std::collections::VecDeque;

use super::types::{LiveDeliveryBudgets, LiveFrame, LiveRecord, LiveToken};

#[derive(Debug, Clone)]
struct PendingRecord {
    record: LiveRecord,
    serialized_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueError {
    Overflow,
    SerializationFailed,
}

/// Bounded per-subscription pending record buffer.
///
/// Accounts for exact UTF-8 serialized record byte lengths and guarantees that
/// every frame built from the queue fits within `max_frame_records` and
/// `max_frame_bytes` (including the serialized `LiveFrame` envelope).
#[derive(Debug)]
pub struct BoundedRecordQueue {
    token: LiveToken,
    budgets: LiveDeliveryBudgets,
    pending: VecDeque<PendingRecord>,
    pending_bytes: usize,
}

impl BoundedRecordQueue {
    pub fn new(token: LiveToken, budgets: LiveDeliveryBudgets) -> Self {
        Self {
            token,
            budgets,
            pending: VecDeque::new(),
            pending_bytes: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.pending.len()
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    pub fn pending_bytes(&self) -> usize {
        self.pending_bytes
    }

    pub fn clear(&mut self) {
        self.pending.clear();
        self.pending_bytes = 0;
    }

    /// Computes the exact serialized UTF-8 byte length of a `LiveFrame` with the given records.
    fn serialized_frame_len(
        token: &LiveToken,
        sequence: u64,
        records: &[LiveRecord],
    ) -> Result<usize, EnqueueError> {
        let probe = LiveFrame {
            subscription: token.clone(),
            sequence,
            records: records.to_vec(),
        };
        serde_json::to_vec(&probe)
            .map(|bytes| bytes.len())
            .map_err(|_| EnqueueError::SerializationFailed)
    }

    /// Computes the envelope overhead for a frame at `sequence` (excluding record payloads and commas).
    fn frame_envelope_len(&self, sequence: u64) -> Result<usize, EnqueueError> {
        Self::serialized_frame_len(&self.token, sequence, &[])
    }

    /// Pushes one record into the bounded queue.
    ///
    /// Rejects with `EnqueueError::Overflow` if:
    /// - the single record cannot fit in a frame (including envelope) at `next_sequence`, OR
    /// - adding the record would exceed `max_pending_records`, OR
    /// - adding the record's serialized bytes would exceed `max_pending_bytes`.
    pub fn push(&mut self, record: LiveRecord, next_sequence: u64) -> Result<(), EnqueueError> {
        let serialized_bytes = serde_json::to_vec(&record)
            .map(|bytes| bytes.len())
            .map_err(|_| EnqueueError::SerializationFailed)?;

        let envelope_bytes = self.frame_envelope_len(next_sequence.max(1))?;
        if envelope_bytes.saturating_add(serialized_bytes) > self.budgets.max_frame_bytes {
            return Err(EnqueueError::Overflow);
        }

        if self.pending.len() >= self.budgets.max_pending_records {
            return Err(EnqueueError::Overflow);
        }

        if self.pending_bytes.saturating_add(serialized_bytes) > self.budgets.max_pending_bytes {
            return Err(EnqueueError::Overflow);
        }

        self.pending.push_back(PendingRecord {
            record,
            serialized_bytes,
        });
        self.pending_bytes += serialized_bytes;
        Ok(())
    }

    /// Pops the next ordered `LiveFrame` within `max_frame_records` and `max_frame_bytes`.
    ///
    /// Returns `Ok(None)` when the queue is empty, or `Err(EnqueueError::Overflow)` if
    /// the front record cannot fit in a frame at `sequence` (for example if the sequence
    /// digit count grew past the exact frame byte boundary).
    pub fn pop_next_frame(&mut self, sequence: u64) -> Result<Option<LiveFrame>, EnqueueError> {
        if self.pending.is_empty() {
            return Ok(None);
        }

        let envelope_bytes = self.frame_envelope_len(sequence)?;
        let mut records = Vec::new();
        let mut frame_bytes = envelope_bytes;

        while records.len() < self.budgets.max_frame_records {
            let Some(front) = self.pending.front() else {
                break;
            };
            let comma_bytes = usize::from(!records.is_empty());
            let next_bytes = frame_bytes
                .saturating_add(comma_bytes)
                .saturating_add(front.serialized_bytes);
            if next_bytes > self.budgets.max_frame_bytes {
                if records.is_empty() {
                    return Err(EnqueueError::Overflow);
                }
                break;
            }
            let item = self.pending.pop_front().expect("checked front");
            self.pending_bytes = self.pending_bytes.saturating_sub(item.serialized_bytes);
            frame_bytes = next_bytes;
            records.push(item.record);
        }

        Ok(Some(LiveFrame {
            subscription: self.token.clone(),
            sequence,
            records,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::types::{ConnectionStatus, LiveOhlcUpdate, LiveVolumeMode};
    use crate::market::Timeframe;

    fn sample_token() -> LiveToken {
        LiveToken {
            id: "11111111-1111-4111-8111-111111111111".to_string(),
            generation: 1,
        }
    }

    fn sample_ohlc(open_time: i64) -> LiveRecord {
        LiveRecord::Ohlc {
            update: LiveOhlcUpdate {
                instrument: "KRAKEN:BTC/USD".to_string(),
                timeframe: Timeframe::H1,
                volume_mode: LiveVolumeMode::Total,
                open_time,
                open: 42000.0,
                high: 42500.0,
                low: 41800.0,
                close: 42300.0,
                volume: 10.5,
                partial_volume: None,
            },
        }
    }

    #[test]
    fn splits_frames_at_max_frame_records_and_preserves_order() {
        let mut queue = BoundedRecordQueue::new(sample_token(), LiveDeliveryBudgets::default());
        for i in 0..40 {
            queue.push(sample_ohlc(1_704_067_200 + i), 1).unwrap();
        }
        assert_eq!(queue.len(), 40);

        let frame1 = queue.pop_next_frame(1).unwrap().unwrap();
        assert_eq!(frame1.sequence, 1);
        assert_eq!(frame1.records.len(), 32);
        assert!(serde_json::to_vec(&frame1).unwrap().len() <= 64 * 1024);

        let frame2 = queue.pop_next_frame(2).unwrap().unwrap();
        assert_eq!(frame2.sequence, 2);
        assert_eq!(frame2.records.len(), 8);
        assert!(queue.is_empty());
        assert_eq!(queue.pending_bytes(), 0);

        // Verify strict ordering across both frames
        let times: Vec<i64> = frame1
            .records
            .into_iter()
            .chain(frame2.records)
            .map(|r| match r {
                LiveRecord::Ohlc { update } => update.open_time,
                LiveRecord::Status { .. } => unreachable!(),
            })
            .collect();
        let expected: Vec<i64> = (0..40).map(|i| 1_704_067_200 + i).collect();
        assert_eq!(times, expected);
    }

    #[test]
    fn enforces_max_frame_bytes_including_envelope_and_splits_frames() {
        let status = LiveRecord::Status {
            status: ConnectionStatus::Live,
        };
        let status_len = serde_json::to_vec(&status).unwrap().len();
        let envelope_len = serde_json::to_vec(&LiveFrame {
            subscription: sample_token(),
            sequence: 1,
            records: vec![],
        })
        .unwrap()
        .len();

        // Allow exactly 2 status records per frame, not 3
        let exact_two = envelope_len + status_len * 2 + 1;
        let budgets = LiveDeliveryBudgets {
            max_frame_bytes: exact_two,
            ..LiveDeliveryBudgets::default()
        };
        let mut queue = BoundedRecordQueue::new(sample_token(), budgets);
        for _ in 0..3 {
            queue.push(status.clone(), 1).unwrap();
        }

        let f1 = queue.pop_next_frame(1).unwrap().unwrap();
        assert_eq!(f1.records.len(), 2);
        assert_eq!(serde_json::to_vec(&f1).unwrap().len(), exact_two);

        let f2 = queue.pop_next_frame(2).unwrap().unwrap();
        assert_eq!(f2.records.len(), 1);
    }

    #[test]
    fn single_record_larger_than_max_frame_bytes_triggers_overflow() {
        let budgets = LiveDeliveryBudgets {
            max_frame_bytes: 100,
            ..LiveDeliveryBudgets::default()
        };
        let mut queue = BoundedRecordQueue::new(sample_token(), budgets);
        assert_eq!(queue.push(sample_ohlc(1), 1), Err(EnqueueError::Overflow));
        assert!(queue.is_empty());
    }

    #[test]
    fn enforces_pending_record_count_and_byte_limits() {
        // Record count limit (default 256)
        let mut queue = BoundedRecordQueue::new(sample_token(), LiveDeliveryBudgets::default());
        for i in 0..256 {
            queue.push(sample_ohlc(i), 1).unwrap();
        }
        assert_eq!(queue.len(), 256);
        assert_eq!(queue.push(sample_ohlc(256), 1), Err(EnqueueError::Overflow));

        // Pending byte limit
        let record = sample_ohlc(1);
        let rec_len = serde_json::to_vec(&record).unwrap().len();
        let byte_budgets = LiveDeliveryBudgets {
            max_pending_records: 256,
            max_pending_bytes: rec_len * 3,
            ..LiveDeliveryBudgets::default()
        };
        let mut byte_queue = BoundedRecordQueue::new(sample_token(), byte_budgets);
        byte_queue.push(sample_ohlc(1), 1).unwrap();
        byte_queue.push(sample_ohlc(2), 1).unwrap();
        byte_queue.push(sample_ohlc(3), 1).unwrap();
        assert_eq!(byte_queue.pending_bytes(), rec_len * 3);
        assert_eq!(
            byte_queue.push(sample_ohlc(4), 1),
            Err(EnqueueError::Overflow)
        );
    }
}
