import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';
import type { LiveClient, LiveClientCallbacks } from './client.ts';
import type { LiveOhlcUpdate } from './formingCandle.ts';

export interface EventSourceLike {
	close(): void;
	addEventListener(type: string, listener: (event: unknown) => void): void;
	removeEventListener(type: string, listener: (event: unknown) => void): void;
}
export type EventSourceFactory = (url: string) => EventSourceLike;
export interface SseLiveClientOptions extends LiveClientCallbacks {
	eventSourceFactory?: EventSourceFactory;
	scheduleReconnect?: (fn: () => void, delayMs: number) => () => void;
	initialBackoffMs?: number;
}

export function createSseLiveClient(options: SseLiveClientOptions): LiveClient {
	const factory = options.eventSourceFactory ?? defaultEventSourceFactory;
	const schedule =
		options.scheduleReconnect ??
		((fn, delay) => {
			const timer = setTimeout(fn, delay);
			return () => clearTimeout(timer);
		});
	let cancelReconnect: (() => void) | null = null;
	let failedAttempts = 0;
	let activeUrl: string | null = null;
	let detach: (() => void) | null = null;
	let stream: EventSourceLike | null = null;
	let status: ConnectionStatus = 'reconnecting';
	let linkStatus: ConnectionStatus = 'reconnecting';
	let upstreamStatus: ConnectionStatus = 'reconnecting';
	function publish() {
		const statuses = [linkStatus, upstreamStatus];
		const next = statuses.includes('stale')
			? 'stale'
			: statuses.includes('reconnecting')
				? 'reconnecting'
				: 'live';
		if (status !== next) {
			status = next;
			options.onStatusChange?.(next);
		}
	}
	function onOpen() {
		failedAttempts = 0;
		linkStatus = 'live';
		publish();
	}
	function onStatus(event: unknown) {
		const value = parseData(event);
		if (value === 'live' || value === 'stale' || value === 'reconnecting') {
			upstreamStatus = value;
			publish();
		}
	}
	function onOhlc(event: unknown) {
		const value = parseData(event);
		if (!Array.isArray(value)) return;
		const updates = value.filter(isLiveOhlcUpdate);
		if (updates.length) options.onUpdate(updates);
	}
	function closeStream() {
		detach?.();
		detach = null;
		stream?.close();
		stream = null;
	}
	function onError() {
		closeStream();
		failedAttempts += 1;
		linkStatus = failedAttempts >= 3 ? 'stale' : 'reconnecting';
		publish();
		const url = activeUrl;
		const delay = Math.min(
			30000,
			(options.initialBackoffMs ?? defaultInitialBackoffMs) * 2 ** (failedAttempts - 1)
		);
		cancelReconnect = schedule(() => {
			cancelReconnect = null;
			if (activeUrl === url && activeUrl) openStream();
		}, delay);
	}
	function openStream() {
		upstreamStatus = 'reconnecting';
		publish();
		try {
			stream = factory(activeUrl!);
		} catch {
			onError();
			return;
		}
		const current = stream;
		const listeners = { open: onOpen, status: onStatus, ohlc: onOhlc, error: onError };
		const registered = Object.entries(listeners).map(([type, listener]) => {
			const guarded = (event: unknown) => {
				if (stream === current) listener(event);
			};
			current.addEventListener(type, guarded);
			return { type, guarded };
		});
		detach = () => {
			for (const { type, guarded } of registered) current.removeEventListener(type, guarded);
		};
	}
	function disconnect() {
		activeUrl = null;
		cancelReconnect?.();
		cancelReconnect = null;
		closeStream();
	}
	function subscribe(pair: string, timeframe: Timeframe) {
		disconnect();
		failedAttempts = 0;
		linkStatus = upstreamStatus = status = 'reconnecting';
		options.onStatusChange?.(status);
		activeUrl = `/api/live?${new URLSearchParams({ pair, tf: timeframe })}`;
		openStream();
	}
	return { connect: subscribe, subscribe, disconnect, getStatus: () => status };
}
function parseData(event: unknown): unknown {
	if (
		typeof event !== 'object' ||
		event === null ||
		!('data' in event) ||
		typeof event.data !== 'string'
	)
		return;
	try {
		return JSON.parse(event.data);
	} catch {
		return;
	}
}

const browserEventSourceFactory: EventSourceFactory = (url) => new EventSource(url);
let defaultEventSourceFactory = browserEventSourceFactory;
let defaultInitialBackoffMs = 1000;
export function configureSseDefaults(overrides: {
	eventSourceFactory?: EventSourceFactory;
	initialBackoffMs?: number;
}): void {
	if (overrides.eventSourceFactory) defaultEventSourceFactory = overrides.eventSourceFactory;
	if (overrides.initialBackoffMs !== undefined)
		defaultInitialBackoffMs = overrides.initialBackoffMs;
}
export function resetSseDefaults(): void {
	defaultEventSourceFactory = browserEventSourceFactory;
	defaultInitialBackoffMs = 1000;
}

function isLiveOhlcUpdate(value: unknown): value is LiveOhlcUpdate {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.pair === 'string' &&
		['intervalMinutes', 'openTime', 'open', 'high', 'low', 'close', 'volume'].every(
			(key) => typeof entry[key] === 'number' && Number.isFinite(entry[key])
		)
	);
}
