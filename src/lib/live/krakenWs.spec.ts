import { describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '#lib/types/market.ts';
import type { LiveOhlcUpdate } from './formingCandle';
import {
	createKrakenLiveClient,
	KRAKEN_WS_URL,
	parseKrakenWsOhlcMessage,
	type WebSocketLike
} from './krakenWs';

class FakeWebSocket implements WebSocketLike {
	readyState = 0; // CONNECTING
	readonly url: string;
	readonly sent: string[] = [];
	closeCalled = false;
	private listeners = new Map<string, Set<(event: unknown) => void>>();

	constructor(url: string) {
		this.url = url;
	}

	send(data: string): void {
		this.sent.push(data);
	}

	close(): void {
		this.closeCalled = true;
		this.readyState = 3;
		this.emit('close', {});
	}

	addEventListener(type: string, listener: (event: unknown) => void): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	open(): void {
		this.readyState = 1; // OPEN
		this.emit('open', {});
	}

	pushMessage(payload: unknown): void {
		const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
		this.emit('message', { data });
	}

	drop(): void {
		this.readyState = 3; // CLOSED
		this.emit('close', {});
	}

	private emit(type: string, event: unknown): void {
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}
}

describe('krakenWs (Kraken WebSocket v2 client & protocol)', () => {
	it('parses ohlc snapshot and update frames and ignores heartbeat, status, and acks', () => {
		expect(parseKrakenWsOhlcMessage(JSON.stringify({ channel: 'heartbeat' }))).toEqual([]);
		expect(
			parseKrakenWsOhlcMessage(JSON.stringify({ channel: 'status', type: 'update', data: [] }))
		).toEqual([]);
		expect(
			parseKrakenWsOhlcMessage(JSON.stringify({ method: 'subscribe', success: true }))
		).toEqual([]);
		expect(parseKrakenWsOhlcMessage('not-json')).toEqual([]);

		const frame = {
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 60,
					interval_begin: '2024-01-01T01:00:00.000000000Z',
					open: 42300.5,
					high: 42500.0,
					low: 42150.2,
					close: 42480.1,
					volume: 15.75
				}
			]
		};

		expect(parseKrakenWsOhlcMessage(JSON.stringify(frame))).toEqual([
			{
				pair: 'BTC/USD',
				intervalMinutes: 60,
				openTime: 1704070800,
				open: 42300.5,
				high: 42500.0,
				low: 42150.2,
				close: 42480.1,
				volume: 15.75
			}
		]);
	});

	it('connects, subscribes on open, delivers updates, and cleanly unsubscribes/resubscribes on Pair or Timeframe switch', () => {
		const sockets: FakeWebSocket[] = [];
		const updates: LiveOhlcUpdate[] = [];
		const statuses: ConnectionStatus[] = [];

		const client = createKrakenLiveClient({
			webSocketFactory: (url) => {
				const ws = new FakeWebSocket(url);
				sockets.push(ws);
				return ws;
			},
			onUpdate: (batch) => updates.push(...batch),
			onStatusChange: (status) => statuses.push(status)
		});

		client.connect('BTC/USD', '1H');
		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe(KRAKEN_WS_URL);
		expect(statuses).toEqual(['reconnecting']);

		sockets[0].open();
		expect(statuses).toEqual(['reconnecting', 'live']);
		expect(JSON.parse(sockets[0].sent[0])).toEqual({
			method: 'subscribe',
			params: {
				channel: 'ohlc',
				symbol: ['BTC/USD'],
				interval: 60,
				snapshot: true
			}
		});

		// Push heartbeat + valid ohlc snapshot
		sockets[0].pushMessage({ channel: 'heartbeat' });
		sockets[0].pushMessage({
			channel: 'ohlc',
			type: 'snapshot',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 60,
					interval_begin: '2024-01-01T01:00:00.000000000Z',
					open: 42000,
					high: 42200,
					low: 41900,
					close: 42100,
					volume: 8.5
				}
			]
		});
		expect(updates).toHaveLength(1);
		expect(updates[0].close).toBe(42100);

		// Switch to 1M (subscribes to interval 1440)
		client.subscribe('BTC/USD', '1M');
		expect(JSON.parse(sockets[0].sent[1])).toEqual({
			method: 'unsubscribe',
			params: {
				channel: 'ohlc',
				symbol: ['BTC/USD'],
				interval: 60
			}
		});
		expect(JSON.parse(sockets[0].sent[2])).toEqual({
			method: 'subscribe',
			params: {
				channel: 'ohlc',
				symbol: ['BTC/USD'],
				interval: 1440,
				snapshot: true
			}
		});

		// Switch Pair to ETH/USD on 1M
		client.subscribe('ETH/USD', '1M');
		expect(JSON.parse(sockets[0].sent[3])).toEqual({
			method: 'unsubscribe',
			params: {
				channel: 'ohlc',
				symbol: ['BTC/USD'],
				interval: 1440
			}
		});
		expect(JSON.parse(sockets[0].sent[4])).toEqual({
			method: 'subscribe',
			params: {
				channel: 'ohlc',
				symbol: ['ETH/USD'],
				interval: 1440,
				snapshot: true
			}
		});

		client.disconnect();
	});

	it('reconnects with exponential backoff on disconnect, transitions to stale after threshold, and recovers to live', () => {
		const sockets: FakeWebSocket[] = [];
		const statuses: ConnectionStatus[] = [];
		const scheduled: Array<{ delayMs: number; run: () => void; cancelled: boolean }> = [];

		const client = createKrakenLiveClient({
			webSocketFactory: (url) => {
				const ws = new FakeWebSocket(url);
				sockets.push(ws);
				return ws;
			},
			initialBackoffMs: 1000,
			maxBackoffMs: 8000,
			staleAfterAttempts: 2,
			scheduleReconnect: (fn, delayMs) => {
				const entry = { delayMs, run: fn, cancelled: false };
				scheduled.push(entry);
				return () => {
					entry.cancelled = true;
				};
			},
			onUpdate: () => {},
			onStatusChange: (status) => statuses.push(status)
		});

		client.connect('BTC/USD', '1D');
		sockets[0].open();
		expect(client.getStatus()).toBe('live');

		// 1st disconnect -> reconnecting, 1000ms backoff
		sockets[0].drop();
		expect(client.getStatus()).toBe('reconnecting');
		expect(scheduled[0].delayMs).toBe(1000);

		// Reconnect attempt 1 fails -> stale (attempt 2 >= staleAfterAttempts), 2000ms backoff
		scheduled[0].run();
		expect(sockets).toHaveLength(2);
		sockets[1].drop();
		expect(client.getStatus()).toBe('stale');
		expect(scheduled[1].delayMs).toBe(2000);

		// Reconnect attempt 2 fails -> still stale, 4000ms backoff
		scheduled[1].run();
		sockets[2].drop();
		expect(scheduled[2].delayMs).toBe(4000);

		// Reconnect attempt 3 succeeds -> live, resubscribes, backoff resets
		scheduled[2].run();
		sockets[3].open();
		expect(client.getStatus()).toBe('live');
		expect(JSON.parse(sockets[3].sent[0])).toEqual({
			method: 'subscribe',
			params: {
				channel: 'ohlc',
				symbol: ['BTC/USD'],
				interval: 1440,
				snapshot: true
			}
		});

		// Subsequent disconnect resets backoff to 1000ms and cancels cleanly on disconnect()
		sockets[3].drop();
		expect(scheduled[3].delayMs).toBe(1000);
		client.disconnect();
		expect(scheduled[3].cancelled).toBe(true);
	});
});
