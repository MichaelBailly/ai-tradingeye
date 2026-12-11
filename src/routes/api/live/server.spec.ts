import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import { handleGetLive } from './handler';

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
	return {
		sockets,
		get: (query = '', signal = new AbortController().signal) =>
			handleGetLive(new URL(`http://localhost/api/live${query}`), signal, hub)
	};
}

describe('GET /api/live handler', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		'?pair=BTCUSD',
		'?pair=BTC/',
		'?pair=/USD',
		'?pair=BTC/USD/EUR',
		'?pair=BTC%20USD/USD',
		'?pair=BTC_ABC/USD',
		'?pair=%20',
		'?tf=5m',
		'?tf=%20'
	])('rejects invalid parameters before opening an upstream connection: %s', async (query) => {
		const { get, sockets } = setup();
		const response = get(query);
		expect(response.status).toBe(400);
		expect(response.headers.get('content-type')).toContain('application/json');
		expect(await response.json()).toEqual({ error: expect.any(String) });
		expect(sockets).toEqual([]);
	});
});

it('streams immediate upstream status with SSE headers and the default Pair and Timeframe', async () => {
	const { get, sockets } = setup();
	const response = get();
	expect(response.status).toBe(200);
	expect(Object.fromEntries(response.headers)).toEqual({
		'content-type': 'text/event-stream',
		'cache-control': 'no-cache',
		connection: 'keep-alive',
		'x-accel-buffering': 'no'
	});
	const reader = response.body!.getReader();
	try {
		expect(new TextDecoder().decode((await reader.read()).value)).toBe(
			'event: status\ndata: "reconnecting"\n\n'
		);
		sockets[0].open();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe(
			'event: status\ndata: "live"\n\n'
		);
		expect(sockets[0].sent).toEqual([
			{
				method: 'subscribe',
				params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440, snapshot: true }
			}
		]);
	} finally {
		await reader.cancel();
	}
});
