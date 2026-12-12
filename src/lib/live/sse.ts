import {
	formatInstrumentForUrl,
	isConnectionStatus,
	isTimeframe,
	type ConnectionStatus,
	type Timeframe
} from '#lib/types/market.ts';
import type { LiveClient, LiveClientCallbacks } from '#lib/live/client.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';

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
	let generation = 0;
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
				: upstreamStatus;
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
		if (isConnectionStatus(value)) {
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
		const failedGeneration = generation;
		const url = activeUrl;
		if (!url) return;
		closeStream();
		failedAttempts += 1;
		linkStatus = failedAttempts >= 3 ? 'stale' : 'reconnecting';
		const delay = Math.min(
			30000,
			(options.initialBackoffMs ?? defaultInitialBackoffMs) * 2 ** (failedAttempts - 1)
		);
		publish();
		if (generation !== failedGeneration) return;
		cancelReconnect = schedule(() => {
			if (generation !== failedGeneration) return;
			cancelReconnect = null;
			openStream();
		}, delay);
	}
	function openStream() {
		const openingGeneration = generation;
		const url = activeUrl;
		if (!url) return;
		closeStream();
		upstreamStatus = 'reconnecting';
		publish();
		if (generation !== openingGeneration) return;
		let current: EventSourceLike;
		try {
			current = factory(url);
		} catch {
			if (generation === openingGeneration) onError();
			return;
		}
		if (generation !== openingGeneration) {
			current.close();
			return;
		}
		stream = current;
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
		generation += 1;
		activeUrl = null;
		cancelReconnect?.();
		cancelReconnect = null;
		closeStream();
	}
	function subscribe(instrument: string, timeframe: Timeframe) {
		disconnect();
		failedAttempts = 0;
		linkStatus = upstreamStatus = status = 'reconnecting';
		activeUrl = `/api/live?${new URLSearchParams({
			instrument: formatInstrumentForUrl(instrument),
			tf: timeframe
		})}`;
		const subscribedGeneration = generation;
		options.onStatusChange?.(status);
		if (generation === subscribedGeneration) openStream();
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
		typeof entry.instrument === 'string' &&
		typeof entry.timeframe === 'string' &&
		isTimeframe(entry.timeframe) &&
		(entry.volumeMode === 'total' ||
			(entry.volumeMode === 'daily' &&
				entry.timeframe === '1M' &&
				entry.partialVolume === undefined)) &&
		(entry.partialVolume === undefined || typeof entry.partialVolume === 'boolean') &&
		['openTime', 'open', 'high', 'low', 'close', 'volume'].every(
			(key) => typeof entry[key] === 'number' && Number.isFinite(entry[key])
		)
	);
}
