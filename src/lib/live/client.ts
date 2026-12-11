import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

export interface LiveClientCallbacks {
	onUpdate(updates: LiveOhlcUpdate[]): void;
	onStatusChange?(status: ConnectionStatus): void;
}
export interface LiveClient {
	connect(pair: string, timeframe: Timeframe): void;
	subscribe(pair: string, timeframe: Timeframe): void;
	disconnect(): void;
	getStatus(): ConnectionStatus;
}
