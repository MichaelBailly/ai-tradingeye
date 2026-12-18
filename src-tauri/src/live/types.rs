use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{Timeframe, parse_instrument_id};

pub const MAX_JS_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
pub const MAX_TOKEN_ID_LEN: usize = 128;

pub const DEFAULT_MAX_FRAME_RECORDS: usize = 32;
pub const DEFAULT_MAX_FRAME_BYTES: usize = 64 * 1024;
pub const DEFAULT_MAX_PENDING_RECORDS: usize = 256;
pub const DEFAULT_MAX_PENDING_BYTES: usize = 256 * 1024;
pub const DEFAULT_FRAME_ACK_DEADLINE: Duration = Duration::from_secs(30);
pub const DEFAULT_IDLE_ACK_INTERVAL: Duration = Duration::from_secs(15);
pub const DEFAULT_SUBSCRIPTION_LEASE: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveToken {
    pub id: String,
    pub generation: u64,
}

impl LiveToken {
    pub fn validate(&self) -> Result<(), IpcError> {
        let trimmed = self.id.trim();
        if trimmed.is_empty()
            || trimmed.len() != self.id.len()
            || self.id.len() > MAX_TOKEN_ID_LEN
            || self.id.chars().any(char::is_whitespace)
        {
            return Err(IpcError::new(
                IpcErrorCode::InvalidInput,
                "Live subscription token id must be a non-empty identifier without whitespace.",
            ));
        }

        if self.generation == 0 || self.generation > MAX_JS_SAFE_INTEGER {
            return Err(IpcError::new(
                IpcErrorCode::InvalidInput,
                "Live subscription generation must be a positive safe integer.",
            ));
        }

        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionStatus {
    Live,
    Delayed,
    MarketClosed,
    Reconnecting,
    Stale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveVolumeMode {
    Total,
    Daily,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveOhlcUpdate {
    pub instrument: String,
    pub timeframe: Timeframe,
    pub volume_mode: LiveVolumeMode,
    pub open_time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partial_volume: Option<bool>,
}

impl LiveOhlcUpdate {
    pub fn is_valid_for(&self, expected_instrument: &str, expected_timeframe: Timeframe) -> bool {
        if self.instrument != expected_instrument || self.timeframe != expected_timeframe {
            return false;
        }
        if self.open_time < 0 {
            return false;
        }
        if !(self.open.is_finite()
            && self.high.is_finite()
            && self.low.is_finite()
            && self.close.is_finite()
            && self.volume.is_finite()
            && self.volume >= 0.0)
        {
            return false;
        }
        match self.volume_mode {
            LiveVolumeMode::Total => true,
            LiveVolumeMode::Daily => {
                matches!(self.timeframe, Timeframe::M1 | Timeframe::W1)
                    && self.partial_volume.is_none()
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LiveRecord {
    Status { status: ConnectionStatus },
    Ohlc { update: LiveOhlcUpdate },
}

impl LiveRecord {
    pub fn is_valid_for(&self, expected_instrument: &str, expected_timeframe: Timeframe) -> bool {
        match self {
            Self::Status { .. } => true,
            Self::Ohlc { update } => update.is_valid_for(expected_instrument, expected_timeframe),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFrame {
    pub subscription: LiveToken,
    pub sequence: u64,
    pub records: Vec<LiveRecord>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveResyncReason {
    Overflow,
    AckTimeout,
    DeliveryFailure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum LiveHealth {
    Active,
    ResyncRequired { reason: LiveResyncReason },
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeLiveResponse {
    pub subscription: LiveToken,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LiveDeliveryBudgets {
    pub max_frame_records: usize,
    pub max_frame_bytes: usize,
    pub max_pending_records: usize,
    pub max_pending_bytes: usize,
    pub frame_ack_deadline: Duration,
    pub idle_ack_interval: Duration,
    pub subscription_lease: Duration,
}

impl Default for LiveDeliveryBudgets {
    fn default() -> Self {
        Self {
            max_frame_records: DEFAULT_MAX_FRAME_RECORDS,
            max_frame_bytes: DEFAULT_MAX_FRAME_BYTES,
            max_pending_records: DEFAULT_MAX_PENDING_RECORDS,
            max_pending_bytes: DEFAULT_MAX_PENDING_BYTES,
            frame_ack_deadline: DEFAULT_FRAME_ACK_DEADLINE,
            idle_ack_interval: DEFAULT_IDLE_ACK_INTERVAL,
            subscription_lease: DEFAULT_SUBSCRIPTION_LEASE,
        }
    }
}

pub fn validate_subscribe_target(
    instrument: &str,
    timeframe: &str,
) -> Result<(String, Timeframe), IpcError> {
    let parsed_instrument = parse_instrument_id(instrument).ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::InvalidInput,
            "Invalid instrument identifier. Expected canonical <EXCHANGE>:<SYMBOL>.",
        )
    })?;
    let parsed_timeframe = Timeframe::parse(timeframe).ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::InvalidInput,
            "Invalid timeframe. Supported values are 1H, 4H, 1D, 1W, and 1M.",
        )
    })?;
    Ok((parsed_instrument.id, parsed_timeframe))
}

pub fn validate_ack_sequence(sequence: u64) -> Result<(), IpcError> {
    if sequence > MAX_JS_SAFE_INTEGER {
        return Err(IpcError::new(
            IpcErrorCode::InvalidInput,
            "Acknowledgement sequence must be a non-negative safe integer.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_live_contract_dtos_with_exact_wire_shapes() {
        let token = LiveToken {
            id: "11111111-1111-4111-8111-111111111111".to_string(),
            generation: 3,
        };
        let frame = LiveFrame {
            subscription: token.clone(),
            sequence: 1,
            records: vec![
                LiveRecord::Status {
                    status: ConnectionStatus::MarketClosed,
                },
                LiveRecord::Ohlc {
                    update: LiveOhlcUpdate {
                        instrument: "KRAKEN:BTC/USD".to_string(),
                        timeframe: Timeframe::M1,
                        volume_mode: LiveVolumeMode::Daily,
                        open_time: 1_704_067_200,
                        open: 42000.0,
                        high: 43000.0,
                        low: 41000.0,
                        close: 42500.0,
                        volume: 12.5,
                        partial_volume: None,
                    },
                },
            ],
        };

        let json = serde_json::to_value(&frame).unwrap();
        assert_eq!(json["subscription"]["id"], token.id);
        assert_eq!(json["subscription"]["generation"], 3);
        assert_eq!(json["sequence"], 1);
        assert_eq!(json["records"][0]["kind"], "status");
        assert_eq!(json["records"][0]["status"], "market_closed");
        assert_eq!(json["records"][1]["kind"], "ohlc");
        assert_eq!(json["records"][1]["update"]["volumeMode"], "daily");
        assert_eq!(json["records"][1]["update"]["openTime"], 1_704_067_200);
        assert!(json["records"][1]["update"].get("partialVolume").is_none());

        assert_eq!(
            serde_json::to_string(&LiveHealth::Active).unwrap(),
            r#"{"state":"active"}"#
        );
        assert_eq!(
            serde_json::to_string(&LiveHealth::ResyncRequired {
                reason: LiveResyncReason::AckTimeout
            })
            .unwrap(),
            r#"{"state":"resync_required","reason":"ack_timeout"}"#
        );
        assert_eq!(
            serde_json::to_string(&LiveHealth::Expired).unwrap(),
            r#"{"state":"expired"}"#
        );
        assert_eq!(
            serde_json::to_value(&SubscribeLiveResponse {
                subscription: token.clone()
            })
            .unwrap()["subscription"]["id"],
            token.id
        );
    }

    #[test]
    fn validates_tokens_targets_and_ohlc_volume_rules() {
        let valid = LiveToken {
            id: "sub-1".to_string(),
            generation: 1,
        };
        assert!(valid.validate().is_ok());

        for invalid in [
            LiveToken {
                id: "".to_string(),
                generation: 1,
            },
            LiveToken {
                id: " sub-1".to_string(),
                generation: 1,
            },
            LiveToken {
                id: "sub 1".to_string(),
                generation: 1,
            },
            LiveToken {
                id: "sub-1".to_string(),
                generation: 0,
            },
            LiveToken {
                id: "sub-1".to_string(),
                generation: MAX_JS_SAFE_INTEGER + 1,
            },
        ] {
            assert_eq!(
                invalid.validate().unwrap_err().code,
                IpcErrorCode::InvalidInput
            );
        }

        assert_eq!(
            validate_subscribe_target("kraken:btc-usd", "1D").unwrap(),
            ("KRAKEN:BTC/USD".to_string(), Timeframe::D1)
        );
        assert_eq!(
            validate_subscribe_target("bad", "1D").unwrap_err().code,
            IpcErrorCode::InvalidInput
        );
        assert_eq!(
            validate_subscribe_target("KRAKEN:BTC/USD", "5M")
                .unwrap_err()
                .code,
            IpcErrorCode::InvalidInput
        );

        let base = LiveOhlcUpdate {
            instrument: "KRAKEN:BTC/USD".to_string(),
            timeframe: Timeframe::M1,
            volume_mode: LiveVolumeMode::Daily,
            open_time: 1_704_067_200,
            open: 100.0,
            high: 110.0,
            low: 90.0,
            close: 105.0,
            volume: 10.0,
            partial_volume: None,
        };
        assert!(base.is_valid_for("KRAKEN:BTC/USD", Timeframe::M1));
        assert!(!base.is_valid_for("KRAKEN:ETH/USD", Timeframe::M1));

        let weekly = LiveOhlcUpdate {
            timeframe: Timeframe::W1,
            ..base.clone()
        };
        assert!(weekly.is_valid_for("KRAKEN:BTC/USD", Timeframe::W1));

        // Daily mode is invalid with partialVolume or a timeframe without daily rollup
        let daily_with_partial = LiveOhlcUpdate {
            partial_volume: Some(true),
            ..base.clone()
        };
        assert!(!daily_with_partial.is_valid_for("KRAKEN:BTC/USD", Timeframe::M1));

        let daily_hourly = LiveOhlcUpdate {
            timeframe: Timeframe::H1,
            ..base.clone()
        };
        assert!(!daily_hourly.is_valid_for("KRAKEN:BTC/USD", Timeframe::H1));

        // Non-finite numbers are rejected
        let nan_update = LiveOhlcUpdate {
            close: f64::NAN,
            ..base
        };
        assert!(!nan_update.is_valid_for("KRAKEN:BTC/USD", Timeframe::M1));
    }
}
