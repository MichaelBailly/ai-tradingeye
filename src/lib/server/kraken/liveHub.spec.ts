import type { KrakenWsOhlcUpdate as LiveOhlcUpdate } from '#lib/server/kraken/wsProtocol.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKrakenLiveHub } from '#lib/server/kraken/liveHub.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
});

class FakeWebSocket {
	readyState = 0;
	sent: unknown[] = [];
	private listeners = new Map<string, Set<(event: unknown) => void>>();
	constructor(readonly url: string) {}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = 3;
		this.emit('close', {});
	}
	addEventListener(type: string, listener: (event: unknown) => void) {
		if (!this.listeners.has(type)) this.listeners.set(type, new Set());
		this.listeners.get(type)!.add(listener);
	}
	removeEventListener(type: string, listener: (event: unknown) => void) {
		this.listeners.get(type)?.delete(listener);
	}
	emit(type: string, event: unknown) {
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
	open() {
		this.readyState = 1;
		this.emit('open', {});
	}
}

function setup() {
	const sockets: FakeWebSocket[] = [];
	const hub = createKrakenLiveHub({
		webSocketFactory: (url) => {
			const socket = new FakeWebSocket(url);
			sockets.push(socket);
			return socket;
		}
	});
	return { hub, sockets };
}

describe('shared Kraken live hub', () => {
	it('opens lazily and reports connecting and live status with a snapshot subscription', () => {
		const { hub, sockets } = setup();
		expect(sockets).toEqual([]);
		const statuses: string[] = [];
		hub.subscribe('BTC/USD', 60, {
			onUpdate: () => {},
			onStatusChange: (status) => statuses.push(status)
		});
		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe('wss://ws.kraken.com/v2');
		expect(statuses).toEqual(['reconnecting']);
		expect(sockets[0].sent).toEqual([]);
		sockets[0].open();
		expect(statuses).toEqual(['reconnecting', 'live']);
		expect(sockets[0].sent).toEqual([
			{
				method: 'subscribe',
				req_id: expect.any(Number),
				params: {
					channel: 'ohlc',
					symbol: ['BTC/USD'],
					interval: 60,
					snapshot: true
				}
			}
		]);
	});
});

function frame(pair = 'BTC/USD', interval = 60, type = 'update') {
	return {
		channel: 'ohlc',
		type,
		data: [
			{
				symbol: pair,
				interval,
				interval_begin: '2024-01-01T01:00:00Z',
				open: 100,
				high: 120,
				low: 90,
				close: 110,
				volume: 5
			}
		]
	};
}

it('shares a channel and fans normalized snapshot and update batches to every listener', () => {
	const { hub, sockets } = setup();
	const first: LiveOhlcUpdate[] = [],
		second: LiveOhlcUpdate[] = [];
	hub.subscribe('BTC/USD', 60, {
		onUpdate: (batch) => first.push(...batch),
		onStatusChange: () => {}
	});
	sockets[0].open();
	const statuses: string[] = [];
	hub.subscribe('BTC/USD', 60, {
		onUpdate: (batch) => second.push(...batch),
		onStatusChange: (status) => statuses.push(status)
	});
	expect(sockets).toHaveLength(1);
	expect(sockets[0].sent).toHaveLength(1);
	expect(statuses).toEqual(['live']);
	for (const type of ['snapshot', 'update'])
		sockets[0].emit('message', { data: JSON.stringify(frame('BTC/USD', 60, type)) });
	const expected = {
		pair: 'BTC/USD',
		intervalMinutes: 60,
		openTime: 1704070800,
		open: 100,
		high: 120,
		low: 90,
		close: 110,
		volume: 5
	};
	expect(first).toEqual([expected, expected]);
	expect(second).toEqual([expected, expected]);
});

it('isolates Pair and interval channels on one socket and releases only the last listener', () => {
	const { hub, sockets } = setup();
	const first: LiveOhlcUpdate[] = [],
		same: LiveOhlcUpdate[] = [],
		daily: LiveOhlcUpdate[] = [],
		eth: LiveOhlcUpdate[] = [];
	const listen = (updates: LiveOhlcUpdate[]) => ({
		onUpdate: (batch: LiveOhlcUpdate[]) => updates.push(...batch),
		onStatusChange: () => {}
	});
	const leaveFirst = hub.subscribe('BTC/USD', 60, listen(first));
	const leaveSame = hub.subscribe('BTC/USD', 60, listen(same));
	hub.subscribe('BTC/USD', 1440, listen(daily));
	sockets[0].open();
	hub.subscribe('ETH/USD', 60, listen(eth));
	expect(sockets).toHaveLength(1);
	expect(sockets[0].sent).toHaveLength(3);
	leaveFirst();
	leaveFirst();
	expect(sockets[0].sent).toHaveLength(3);
	sockets[0].emit('message', {
		data: JSON.stringify({
			channel: 'ohlc',
			type: 'update',
			data: [...frame().data, ...frame('BTC/USD', 1440).data, ...frame('ETH/USD').data]
		})
	});
	expect(first).toEqual([]);
	expect(same.map((update) => [update.pair, update.intervalMinutes])).toEqual([['BTC/USD', 60]]);
	expect(daily.map((update) => [update.pair, update.intervalMinutes])).toEqual([['BTC/USD', 1440]]);
	expect(eth.map((update) => [update.pair, update.intervalMinutes])).toEqual([['ETH/USD', 60]]);
	leaveSame();
	leaveSame();
	vi.advanceTimersByTime(5_000);
	expect(sockets[0].sent).toHaveLength(4);
	expect(sockets[0].sent[3]).toEqual({
		method: 'unsubscribe',
		params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 60 }
	});
	sockets[0].emit('message', { data: JSON.stringify(frame()) });
	expect(same).toHaveLength(1);
});

it('ignores malformed and unrelated frames and reports upstream loss to active listeners', () => {
	const { hub, sockets } = setup();
	const updates: LiveOhlcUpdate[] = [],
		statuses: string[] = [];
	hub.subscribe('BTC/USD', 60, {
		onUpdate: (batch) => updates.push(...batch),
		onStatusChange: (status) => statuses.push(status)
	});
	sockets[0].open();
	for (const data of [
		'bad JSON',
		'null',
		'[]',
		JSON.stringify({ channel: 'heartbeat' }),
		JSON.stringify({ channel: 'status', type: 'update', data: [] }),
		JSON.stringify({ method: 'subscribe', success: true }),
		JSON.stringify({ channel: 'ohlc', type: 'update', data: [null, { symbol: 'BTC/USD' }] })
	]) {
		sockets[0].emit('message', { data });
	}
	sockets[0].emit('message', { data: new Uint8Array() });
	sockets[0].emit('message', null);
	expect(updates).toEqual([]);
	sockets[0].close();
	expect(statuses).toEqual(['reconnecting', 'live', 'reconnecting']);
});

it('counts registrations independently even when they share the same callbacks', () => {
	const { hub, sockets } = setup();
	const updates: LiveOhlcUpdate[] = [];
	const subscriber = {
		onUpdate: (batch: LiveOhlcUpdate[]) => updates.push(...batch),
		onStatusChange: () => {}
	};
	const leaveFirst = hub.subscribe('BTC/USD', 60, subscriber);
	const leaveSecond = hub.subscribe('BTC/USD', 60, subscriber);
	sockets[0].open();
	leaveFirst();
	sockets[0].emit('message', { data: JSON.stringify(frame()) });
	expect(updates).toHaveLength(1);
	expect(sockets[0].sent).toHaveLength(1);
	leaveSecond();
	vi.advanceTimersByTime(5_000);
	expect(sockets[0].sent).toHaveLength(2);
});
