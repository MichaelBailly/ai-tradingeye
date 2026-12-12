import { afterEach, expect, it, vi } from 'vitest';
import { createSseLiveClient } from '#lib/live/sse.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { createFakeSseHarness } from '#lib/testing/fakeEventSource.ts';
import type { ConnectionStatus } from '#lib/types/market.ts';

function harness(onStatusChange?: (status: ConnectionStatus) => void) {
	const { streams, eventSourceFactory } = createFakeSseHarness();
	const updates: LiveOhlcUpdate[][] = [];
	const client = createSseLiveClient({
		onStatusChange,
		eventSourceFactory,
		onUpdate: (batch) => updates.push(batch)
	});
	return { client, streams, updates };
}
afterEach(() => vi.useRealTimers());
it('connects to same-origin SSE and delivers OHLC arrays through the live adapter', () => {
	const { client, streams, updates } = harness();
	client.connect('KRAKEN:BTC/USD', '1H');
	expect(streams[0].url).toBe('/api/live?instrument=KRAKEN%3ABTC-USD&tf=1H');
	streams[0].emit('open');
	expect(client.getStatus()).toBe('reconnecting');
	streams[0].emit('status', 'live');
	expect(client.getStatus()).toBe('live');
	const update: LiveOhlcUpdate = {
		volumeMode: 'total',
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1H',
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
	client.connect('KRAKEN:BTC/USD', '1D');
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
	client.connect('KRAKEN:BTC/USD', '1H');
	streams[0].emit('error');
	expect(client.getStatus()).toBe('reconnecting');
	vi.advanceTimersByTime(1000);
	streams[1].emit('error');
	expect(client.getStatus()).toBe('reconnecting');
	vi.advanceTimersByTime(2000);
	streams[2].emit('error');
	expect(client.getStatus()).toBe('stale');
	client.subscribe('KRAKEN:ETH/USD', '1M');
	expect(streams[3].url).toBe('/api/live?instrument=KRAKEN%3AETH-USD&tf=1M');
	expect(client.getStatus()).toBe('reconnecting');
	streams[3].emit('status', 'live');
	streams[3].emit('open');
	expect(client.getStatus()).toBe('live');
	streams[0].emit('status', 'stale');
	streams[0].emit('ohlc', [{}]);
	expect(updates).toEqual([]);
	expect(client.getStatus()).toBe('live');
	client.subscribe('KRAKEN:ETH/USD', '1D');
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
	client.connect('KRAKEN:BTC/USD', '1H');
	streams[0].emit('open');
	streams[0].emit('status', { status: 'live' });
	expect(client.getStatus()).toBe('reconnecting');
	for (const payload of [null, {}, 'bad', [null, {}, { instrument: 'KRAKEN:BTC/USD' }]])
		streams[0].emit('ohlc', payload);
	expect(updates).toEqual([]);
	client.disconnect();
});

it.each(['KRAKEN:ETH/USD', 'KRAKEN:BTC/USD'])(
	'keeps only the replacement stream when an error status callback subscribes to %s',
	(instrument) => {
		vi.useFakeTimers();
		let switchOnError = false;
		const { client, streams } = harness((status) => {
			if (switchOnError && status === 'reconnecting') {
				switchOnError = false;
				client.subscribe(instrument, '1H');
			}
		});
		client.connect('KRAKEN:BTC/USD', '1H');
		streams[0].emit('open');
		streams[0].emit('status', 'live');
		switchOnError = true;
		streams[0].emit('error');
		vi.advanceTimersByTime(60000);
		expect(streams.map((stream) => stream.url)).toEqual([
			'/api/live?instrument=KRAKEN%3ABTC-USD&tf=1H',
			`/api/live?instrument=${encodeURIComponent(instrument.replace('/', '-'))}&tf=1H`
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
	client.connect('KRAKEN:BTC/USD', '1H');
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

it.each(['delayed', 'market_closed'] as const)(
	'surfaces "%s" status and preserves stale > reconnecting precedence',
	(upstreamStatus) => {
		vi.useFakeTimers();
		const transitions: ConnectionStatus[] = [];
		const { client, streams } = harness((status) => transitions.push(status));

		client.connect('NASDAQ:AAPL', '1D');
		expect(streams[0].url).toBe('/api/live?instrument=NASDAQ%3AAAPL&tf=1D');
		expect(client.getStatus()).toBe('reconnecting');

		// While link is still connecting, reconnecting overrides delayed/market_closed
		streams[0].emit('status', upstreamStatus);
		expect(client.getStatus()).toBe('reconnecting');

		// Once link opens, upstream status surfaces
		streams[0].emit('open');
		expect(client.getStatus()).toBe(upstreamStatus);

		// Upstream stale overrides delayed/market_closed
		streams[0].emit('status', 'stale');
		expect(client.getStatus()).toBe('stale');

		// Recovers back to delayed/market_closed
		streams[0].emit('status', upstreamStatus);
		expect(client.getStatus()).toBe(upstreamStatus);

		// Link drop transitions to reconnecting and escalates to stale after 3 failures
		streams[0].emit('error');
		expect(client.getStatus()).toBe('reconnecting');
		vi.advanceTimersByTime(1000);
		streams[1].emit('error');
		expect(client.getStatus()).toBe('reconnecting');
		vi.advanceTimersByTime(2000);
		streams[2].emit('error');
		expect(client.getStatus()).toBe('stale');

		expect(transitions).toEqual([
			'reconnecting',
			upstreamStatus,
			'stale',
			upstreamStatus,
			'reconnecting',
			'stale'
		]);
		client.disconnect();
	}
);

it('validates total and daily volume meanings and rejects ambiguous or malformed updates', () => {
	const { client, streams, updates } = harness();
	client.connect('KRAKEN:BTC/USD', '1M');
	const total: LiveOhlcUpdate = {
		instrument: 'KRAKEN:BTC/USD',
		timeframe: '1M',
		volumeMode: 'total',
		openTime: 1704067200,
		open: 100,
		high: 110,
		low: 90,
		close: 105,
		volume: 120
	};
	const daily: LiveOhlcUpdate = { ...total, volumeMode: 'daily', openTime: 1705276800 };
	const partial = { ...total, partialVolume: true };
	const full = { ...total, partialVolume: false };
	streams[0].emit('ohlc', [
		{ ...total, volumeMode: undefined },
		{ ...total, volumeMode: 'unknown' },
		{ ...daily, timeframe: '1H' },
		{ ...daily, partialVolume: true },
		{ ...total, partialVolume: 'true' },
		{ ...total, partialVolume: null },
		total,
		daily,
		partial,
		full
	]);
	expect(updates).toEqual([[total, daily, partial, full]]);
	client.disconnect();
});
