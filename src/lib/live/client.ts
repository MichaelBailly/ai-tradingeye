import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

export type LiveRecoveryReason =
	| 'upstream_reconnect'
	| 'resume'
	| 'network_restore'
	| 'overflow'
	| 'ack_timeout'
	| 'delivery_failure'
	| 'expired'
	| 'invalid_frame'
	| 'callback_error'
	| 'observation_timeout'
	| 'ipc_failure';

export interface LiveRecoverySignal {
	reason: LiveRecoveryReason;
}

export interface LiveClientCallbacks {
	onUpdate(updates: LiveOhlcUpdate[]): void;
	onStatusChange?(status: ConnectionStatus): void;
	onRecoveryRequired?(event: LiveRecoverySignal): void;
}
export interface LiveClient {
	connect(instrument: string, timeframe: Timeframe): void;
	subscribe(instrument: string, timeframe: Timeframe): void;
	disconnect(): void;
	getStatus(): ConnectionStatus;
}
