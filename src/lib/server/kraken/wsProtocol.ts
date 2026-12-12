export interface KrakenWsOhlcUpdate {
	pair: string;
	intervalMinutes: number;
	/** UTC bucket open time in Unix seconds */
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
}

export const KRAKEN_WS_URL = 'wss://ws.kraken.com/v2';

export interface WebSocketLike {
	readonly readyState: number;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	addEventListener(
		type: 'open' | 'message' | 'close' | 'error',
		listener: (event: unknown) => void
	): void;
	removeEventListener(
		type: 'open' | 'message' | 'close' | 'error',
		listener: (event: unknown) => void
	): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export type ReconnectScheduler = (fn: () => void, delayMs: number) => () => void;

interface KrakenWsOhlcEntry {
	symbol?: unknown;
	interval?: unknown;
	interval_begin?: unknown;
	open?: unknown;
	high?: unknown;
	low?: unknown;
	close?: unknown;
	volume?: unknown;
}

interface KrakenWsEnvelope {
	channel?: unknown;
	type?: unknown;
	data?: unknown;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

export function parseKrakenWsOhlcMessage(raw: string): KrakenWsOhlcUpdate[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}

	if (typeof parsed !== 'object' || parsed === null) {
		return [];
	}

	const msg = parsed as KrakenWsEnvelope;
	if (msg.channel !== 'ohlc') {
		return [];
	}
	if (msg.type !== 'snapshot' && msg.type !== 'update') {
		return [];
	}
	if (!Array.isArray(msg.data)) {
		return [];
	}

	const updates: KrakenWsOhlcUpdate[] = [];
	for (const item of msg.data) {
		if (typeof item !== 'object' || item === null) continue;
		const entry = item as KrakenWsOhlcEntry;
		if (typeof entry.symbol !== 'string' || typeof entry.interval_begin !== 'string') continue;
		if (
			!isFiniteNumber(entry.interval) ||
			!isFiniteNumber(entry.open) ||
			!isFiniteNumber(entry.high) ||
			!isFiniteNumber(entry.low) ||
			!isFiniteNumber(entry.close) ||
			!isFiniteNumber(entry.volume)
		) {
			continue;
		}
		const openMs = Date.parse(entry.interval_begin);
		if (!Number.isFinite(openMs)) continue;

		updates.push({
			pair: entry.symbol,
			intervalMinutes: entry.interval,
			openTime: Math.floor(openMs / 1000),
			open: entry.open,
			high: entry.high,
			low: entry.low,
			close: entry.close,
			volume: entry.volume
		});
	}

	return updates;
}
