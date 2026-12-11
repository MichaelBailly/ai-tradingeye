import { afterEach, expect, it, vi } from 'vitest';
import { createSseLiveClient, type EventSourceLike } from './sse.ts';
import type { LiveOhlcUpdate } from './formingCandle.ts';
import type { ConnectionStatus } from '#lib/types/market.ts';

class FakeEventSource implements EventSourceLike {
	closed = false;
	listeners = new Map<string, Set<(event: unknown) => void>>();
	constructor(readonly url: string) {}
	addEventListener(type: string, listener: (event: unknown) => void) {
		const listeners = this.listeners.get(type) ?? new Set();
		listeners.add(listener);
		this.listeners.set(type, listeners);
	}
	removeEventListener(type: string, listener: (event: unknown) => void) {
		this.listeners.get(type)?.delete(listener);
	}
	close() {
		this.closed = true;
	}
	emit(type: string, payload?: unknown) {
		for (const listener of this.listeners.get(type) ?? [])
			listener({ data: JSON.stringify(payload) });
	}
}
function harness(onStatusChange?: (status: ConnectionStatus) => void) {
	const streams: FakeEventSource[] = [];
	const updates: LiveOhlcUpdate[][] = [];
	const client = createSseLiveClient({
		onStatusChange,
		eventSourceFactory: (url) => {
			const stream = new FakeEventSource(url);
			streams.push(stream);
			return stream;
		},
		onUpdate: (batch) => updates.push(batch)
	});
	return { client, streams, updates };
}
afterEach(() => vi.useRealTimers());
it('connects to same-origin SSE and delivers OHLC arrays through the live adapter', () => {
	const { client, streams, updates } = harness();
	client.connect('BTC/USD', '1H');
	expect(streams[0].url).toBe('/api/live?pair=BTC%2FUSD&tf=1H');
	streams[0].emit('open');
	expect(client.getStatus()).toBe('reconnecting');
	streams[0].emit('status', 'live');
	expect(client.getStatus()).toBe('live');
	const update = {
		pair: 'BTC/USD',
		intervalMinutes: 60,
		openTime: 1704070800,
		open: 42000,
		high: 43000,
		low: 41000,
		close: 42500,
		volume: 5
	};
	streams[0].emit('ohlc', [update]);
	expect(updates).toEqual([[update]]);
	client.disconnect();
});
it('combines both hops, backs off to 30s, becomes stale after three failures and recovers', () => {
	vi.useFakeTimers();
	const { client, streams } = harness();
	client.connect('BTC/USD', '1D');
	streams[0].emit('status', 'live');
	expect(client.getStatus()).toBe('reconnecting');
	streams[0].emit('open');
	streams[0].emit('status', 'stale');
	expect(client.getStatus()).toBe('stale');
	streams[0].emit('error');
	expect(streams[0].closed).toBe(true);
	expect(client.getStatus()).toBe('stale');
	for (const [index, delay] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
		vi.advanceTimersByTime(delay - 1);
		expect(streams).toHaveLength(index + 1);
		vi.advanceTimersByTime(1);
		expect(streams).toHaveLength(index + 2);
		streams[index + 1].emit('error');
	}
	expect(client.getStatus()).toBe('stale');
	vi.advanceTimersByTime(30000);
	const recovered = streams.at(-1)!;
	recovered.emit('open');
	expect(client.getStatus()).toBe('reconnecting');
	recovered.emit('status', 'reconnecting');
	expect(client.getStatus()).toBe('reconnecting');
	recovered.emit('status', 'live');
	expect(client.getStatus()).toBe('live');
	recovered.emit('error');
	vi.advanceTimersByTime(1000);
	expect(streams.at(-1)).not.toBe(recovered);
	client.disconnect();
});
it('counts local failures independently, resets on selection, and cancels all activity on disconnect', () => {
	vi.useFakeTimers();
	const { client, streams, updates } = harness();
	client.connect('BTC/USD', '1H');
	streams[0].emit('error');
	expect(client.getStatus()).toBe('reconnecting');
	vi.advanceTimersByTime(1000);
	streams[1].emit('error');
	expect(client.getStatus()).toBe('reconnecting');
	vi.advanceTimersByTime(2000);
	streams[2].emit('error');
	expect(client.getStatus()).toBe('stale');
	client.subscribe('ETH/USD', '1M');
	expect(streams[3].url).toBe('/api/live?pair=ETH%2FUSD&tf=1M');
	expect(client.getStatus()).toBe('reconnecting');
	streams[3].emit('status', 'live');
	streams[3].emit('open');
	expect(client.getStatus()).toBe('live');
	streams[0].emit('status', 'stale');
	streams[0].emit('ohlc', [{}]);
	expect(updates).toEqual([]);
	expect(client.getStatus()).toBe('live');
	client.subscribe('ETH/USD', '1D');
	expect(streams[3].closed).toBe(true);
	expect(streams[3].listeners.get('ohlc')?.size).toBe(0);
	streams[4].emit('error');
	client.disconnect();
	vi.runAllTimers();
	expect(streams).toHaveLength(5);
	expect(streams.every((s) => s.closed)).toBe(true);
});
it('ignores malformed SSE payloads and delivers only valid OHLC entries', () => {
	const { client, streams, updates } = harness();
	client.connect('BTC/USD', '1H');
	streams[0].emit('open');
	streams[0].emit('status', { status: 'live' });
	expect(client.getStatus()).toBe('reconnecting');
	for (const payload of [null, {}, 'bad', [null, {}, { pair: 'BTC/USD' }]])
		streams[0].emit('ohlc', payload);
	expect(updates).toEqual([]);
	client.disconnect();
});

it.each(['ETH/USD', 'BTC/USD'])(
	'keeps only the replacement stream when an error status callback subscribes to %s',
	(pair) => {
		vi.useFakeTimers();
		let switchOnError = false;
		const { client, streams } = harness((status) => {
			if (switchOnError && status === 'reconnecting') {
				switchOnError = false;
				client.subscribe(pair, '1H');
			}
		});
		client.connect('BTC/USD', '1H');
		streams[0].emit('open');
		streams[0].emit('status', 'live');
		switchOnError = true;
		streams[0].emit('error');
		vi.advanceTimersByTime(60000);
		expect(streams.map((stream) => stream.url)).toEqual([
			'/api/live?pair=BTC%2FUSD&tf=1H',
			`/api/live?pair=${encodeURIComponent(pair)}&tf=1H`
		]);
		expect(streams[0].closed).toBe(true);
		expect(streams[1].closed).toBe(false);
		streams[1].emit('open');
		streams[1].emit('status', 'live');
		expect(client.getStatus()).toBe('live');
		client.disconnect();
		expect(streams.every((stream) => stream.closed)).toBe(true);
	}
);

it('leaves no retry or stream when an error status callback disconnects', () => {
	vi.useFakeTimers();
	let disconnectOnError = false;
	const { client, streams } = harness((status) => {
		if (disconnectOnError && status === 'reconnecting') client.disconnect();
	});
	client.connect('BTC/USD', '1H');
	streams[0].emit('open');
	streams[0].emit('status', 'live');
	disconnectOnError = true;
	streams[0].emit('error');
	expect(vi.getTimerCount()).toBe(0);
	vi.advanceTimersByTime(60000);
	expect(streams).toHaveLength(1);
	expect(streams[0].closed).toBe(true);
	expect([...streams[0].listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
});
