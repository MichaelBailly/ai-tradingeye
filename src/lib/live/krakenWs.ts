import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';
import { getKrakenWsInterval, type LiveOhlcUpdate } from './formingCandle';

export const KRAKEN_WS_URL = 'wss://ws.kraken.com/v2';

const WS_OPEN = 1;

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

export interface KrakenLiveClientOptions {
	url?: string;
	webSocketFactory?: WebSocketFactory;
	initialBackoffMs?: number;
	maxBackoffMs?: number;
	backoffMultiplier?: number;
	staleAfterAttempts?: number;
	scheduleReconnect?: ReconnectScheduler;
	onUpdate: (updates: LiveOhlcUpdate[]) => void;
	onStatusChange?: (status: ConnectionStatus) => void;
}

export interface KrakenLiveClient {
	connect(pair: string, timeframe: Timeframe): void;
	subscribe(pair: string, timeframe: Timeframe): void;
	disconnect(): void;
	getStatus(): ConnectionStatus;
}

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

export function parseKrakenWsOhlcMessage(raw: string): LiveOhlcUpdate[] {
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

	const updates: LiveOhlcUpdate[] = [];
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

const browserWebSocketFactory: WebSocketFactory = (url) => new WebSocket(url);

let defaultWebSocketFactory: WebSocketFactory = browserWebSocketFactory;
let defaultInitialBackoffMs = 1000;

export function configureKrakenWsDefaults(overrides: {
	webSocketFactory?: WebSocketFactory;
	initialBackoffMs?: number;
}): void {
	if (overrides.webSocketFactory) {
		defaultWebSocketFactory = overrides.webSocketFactory;
	}
	if (overrides.initialBackoffMs !== undefined) {
		defaultInitialBackoffMs = overrides.initialBackoffMs;
	}
}

export function resetKrakenWsDefaults(): void {
	defaultWebSocketFactory = browserWebSocketFactory;
	defaultInitialBackoffMs = 1000;
}

const defaultReconnectScheduler: ReconnectScheduler = (fn, delayMs) => {
	const timer = setTimeout(fn, delayMs);
	return () => {
		clearTimeout(timer);
	};
};

interface ActiveSubscription {
	pair: string;
	intervalMinutes: number;
}

export function createKrakenLiveClient(options: KrakenLiveClientOptions): KrakenLiveClient {
	const url = options.url ?? KRAKEN_WS_URL;
	const webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory;
	const initialBackoffMs = options.initialBackoffMs ?? defaultInitialBackoffMs;
	const maxBackoffMs = options.maxBackoffMs ?? 30000;
	const backoffMultiplier = options.backoffMultiplier ?? 2;
	const staleAfterAttempts = options.staleAfterAttempts ?? 3;
	const scheduleReconnect = options.scheduleReconnect ?? defaultReconnectScheduler;

	let socket: WebSocketLike | null = null;
	let desiredSub: ActiveSubscription | null = null;
	let sentSub: ActiveSubscription | null = null;
	let status: ConnectionStatus = 'reconnecting';
	let disconnected = true;
	let reconnectAttempt = 0;
	let cancelReconnect: (() => void) | null = null;

	function setStatus(next: ConnectionStatus, forceNotify = false): void {
		if (!forceNotify && status === next) return;
		status = next;
		options.onStatusChange?.(next);
	}

	function sendJson(ws: WebSocketLike, payload: Record<string, unknown>): void {
		if (ws.readyState !== WS_OPEN) return;
		ws.send(JSON.stringify(payload));
	}

	function syncSubscriptionOnOpenSocket(): void {
		if (!socket || socket.readyState !== WS_OPEN) return;

		if (
			sentSub &&
			(!desiredSub ||
				sentSub.pair !== desiredSub.pair ||
				sentSub.intervalMinutes !== desiredSub.intervalMinutes)
		) {
			sendJson(socket, {
				method: 'unsubscribe',
				params: {
					channel: 'ohlc',
					symbol: [sentSub.pair],
					interval: sentSub.intervalMinutes
				}
			});
			sentSub = null;
		}

		if (
			desiredSub &&
			(!sentSub ||
				sentSub.pair !== desiredSub.pair ||
				sentSub.intervalMinutes !== desiredSub.intervalMinutes)
		) {
			sendJson(socket, {
				method: 'subscribe',
				params: {
					channel: 'ohlc',
					symbol: [desiredSub.pair],
					interval: desiredSub.intervalMinutes,
					snapshot: true
				}
			});
			sentSub = { ...desiredSub };
		}
	}

	function detachSocket(ws: WebSocketLike): void {
		ws.removeEventListener('open', handleOpen);
		ws.removeEventListener('message', handleMessage);
		ws.removeEventListener('close', handleClose);
		ws.removeEventListener('error', handleError);
	}

	function handleOpen(): void {
		if (disconnected) return;
		reconnectAttempt = 0;
		sentSub = null;
		setStatus('live');
		syncSubscriptionOnOpenSocket();
	}

	function handleMessage(event: unknown): void {
		if (disconnected) return;
		if (typeof event !== 'object' || event === null || !('data' in event)) return;
		const data = event.data;
		if (typeof data !== 'string') return;
		const updates = parseKrakenWsOhlcMessage(data);
		if (updates.length > 0) {
			options.onUpdate(updates);
		}
	}

	function handleError(): void {
		// Close event will follow and handle reconnect scheduling.
	}

	function handleClose(): void {
		if (socket) {
			detachSocket(socket);
			socket = null;
		}
		sentSub = null;

		if (disconnected) return;

		reconnectAttempt += 1;
		const nextStatus: ConnectionStatus =
			reconnectAttempt >= staleAfterAttempts ? 'stale' : 'reconnecting';
		setStatus(nextStatus);

		const delayMs = Math.min(
			maxBackoffMs,
			Math.round(initialBackoffMs * Math.pow(backoffMultiplier, reconnectAttempt - 1))
		);

		cancelReconnect?.();
		cancelReconnect = scheduleReconnect(() => {
			cancelReconnect = null;
			if (!disconnected) {
				openSocket();
			}
		}, delayMs);
	}

	function openSocket(): void {
		if (socket) {
			detachSocket(socket);
			socket = null;
		}
		sentSub = null;
		const ws = webSocketFactory(url);
		socket = ws;
		ws.addEventListener('open', handleOpen);
		ws.addEventListener('message', handleMessage);
		ws.addEventListener('close', handleClose);
		ws.addEventListener('error', handleError);
	}

	return {
		connect(pair: string, timeframe: Timeframe): void {
			const intervalMinutes = getKrakenWsInterval(timeframe);
			desiredSub = { pair, intervalMinutes };
			if (!disconnected && socket) {
				syncSubscriptionOnOpenSocket();
				return;
			}
			disconnected = false;
			reconnectAttempt = 0;
			cancelReconnect?.();
			cancelReconnect = null;
			setStatus('reconnecting', true);
			openSocket();
		},

		subscribe(pair: string, timeframe: Timeframe): void {
			const intervalMinutes = getKrakenWsInterval(timeframe);
			desiredSub = { pair, intervalMinutes };
			if (disconnected) {
				this.connect(pair, timeframe);
				return;
			}
			syncSubscriptionOnOpenSocket();
		},

		disconnect(): void {
			disconnected = true;
			cancelReconnect?.();
			cancelReconnect = null;
			const current = socket;
			socket = null;
			sentSub = null;
			if (current) {
				detachSocket(current);
				current.close(1000, 'Client disconnect');
			}
		},

		getStatus(): ConnectionStatus {
			return status;
		}
	};
}
