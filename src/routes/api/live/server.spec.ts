import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import type { FetchFn } from '#lib/server/kraken/client.ts';
import { createKrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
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
	const registry = createDefaultProviderRegistry({ krakenLiveHub: hub });
	return {
		sockets,
		get: (query = '', signal = new AbortController().signal) =>
			handleGetLive(new URL(`http://localhost/api/live${query}`), signal, registry)
	};
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
});

function ohlcFrame(pair = 'BTC/USD', interval = 60, close = 110) {
	return JSON.stringify({
		channel: 'ohlc',
		type: 'update',
		data: [
			{
				symbol: pair,
				interval,
				interval_begin: '2024-01-01T00:00:00Z',
				open: 100,
				high: 120,
				low: 90,
				close,
				volume: 5
			}
		]
	});
}

async function readFrame(reader: ReadableStreamDefaultReader<Uint8Array>) {
	return new TextDecoder().decode((await reader.read()).value);
}

it('replays the latest Forming Candle only to a late subscriber of the same channel', async () => {
	const { get, sockets } = setup();
	const first = get('?tf=1H').body!.getReader();
	await first.read();
	sockets[0].open();
	await first.read();
	sockets[0].emit('message', { data: ohlcFrame() });
	await first.read();
	sockets[0].emit('message', { data: ohlcFrame('BTC/USD', 60, 115) });
	const latest = await readFrame(first);
	const late = get('?tf=1H').body!.getReader();
	expect(await readFrame(late)).toBe('event: status\ndata: "live"\n\n');
	// The keepalive provides a bounded observation if replay is missing.
	vi.advanceTimersByTime(15_000);
	expect(await readFrame(late)).toBe(latest);
	expect(latest).toContain('"close":115');
	const other = get('?tf=4H').body!.getReader();
	await other.read();
	vi.advanceTimersByTime(15_000);
	expect(await readFrame(other)).toBe(': keepalive\n\n');
	expect(sockets[0].sent).toHaveLength(2);
	await Promise.all([first.cancel(), late.cancel(), other.cancel()]);
});

describe('GET /api/live handler', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		'?instrument=BTCUSD',
		'?instrument=BTC/USD',
		'?instrument=KRAKEN:BTC/',
		'?instrument=KRAKEN:/USD',
		'?instrument=KRAKEN:BTC/USD/EUR',
		'?instrument=KRAKEN:BTC%20USD/USD',
		'?instrument=KRAKEN:BTC_ABC/USD',
		'?instrument=%20',
		'?instrument=UNKNOWN:AAPL',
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
				req_id: expect.any(Number),
				params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440, snapshot: true }
			}
		]);
	} finally {
		await reader.cancel();
	}
});

it.each([
	['1H', 60],
	['4H', 240],
	['1D', 1440],
	['1W', 10080],
	['1M', 1440]
])(
	'normalizes the Pair and streams OHLC batches for %s using Kraken interval %i',
	async (tf, interval) => {
		const { get, sockets } = setup();
		const response = get(`?instrument=%20kraken:eth-usd%20&tf=%20${tf.toLowerCase()}%20`);
		const reader = response.body!.getReader();
		try {
			await reader.read();
			sockets[0].open();
			await reader.read();
			expect(sockets[0].sent).toEqual([
				{
					method: 'subscribe',
					req_id: expect.any(Number),
					params: { channel: 'ohlc', symbol: ['ETH/USD'], interval, snapshot: true }
				}
			]);
			sockets[0].emit('message', {
				data: JSON.stringify({
					channel: 'ohlc',
					type: 'update',
					data: [
						{
							symbol: 'ETH/USD',
							interval,
							interval_begin: '2024-01-01T00:00:00Z',
							open: 100,
							high: 120,
							low: 90,
							close: 110,
							volume: 5
						}
					]
				})
			});
			expect(new TextDecoder().decode((await reader.read()).value)).toBe(
				`event: ohlc\ndata: [{"instrument":"KRAKEN:ETH/USD","volumeMode":"${tf === '1M' ? 'daily' : 'total'}","timeframe":"${tf}","openTime":1704067200,"open":100,"high":120,"low":90,"close":110,"volume":5}]\n\n`
			);
		} finally {
			await reader.cancel();
		}
	}
);

it('sends periodic keepalive comments while the connection is idle', async () => {
	vi.useFakeTimers();
	const { get } = setup();
	const reader = get().body!.getReader();
	try {
		await reader.read();
		for (let i = 0; i < 2; i++) {
			vi.advanceTimersByTime(15_000);
			expect(new TextDecoder().decode((await reader.read()).value)).toBe(': keepalive\n\n');
		}
	} finally {
		await reader.cancel();
		vi.useRealTimers();
	}
});

it.each(['abort', 'cancel'])(
	'releases only the disconnected SSE client on %s and stops delivering frames',
	async (method) => {
		vi.useFakeTimers();
		const { get, sockets } = setup();
		const aborter = new AbortController();
		const first = get('', aborter.signal).body!.getReader();
		const second = get().body!.getReader();
		try {
			await first.read();
			await second.read();
			sockets[0].open();
			await first.read();
			await second.read();
			if (method === 'abort') aborter.abort();
			else await first.cancel();
			expect(await first.read()).toEqual({ value: undefined, done: true });
			expect(sockets[0].sent).toHaveLength(1);
			vi.advanceTimersByTime(15_000);
			expect(new TextDecoder().decode((await second.read()).value)).toBe(': keepalive\n\n');
			await second.cancel();
			aborter.abort();
			vi.advanceTimersByTime(60_000);
			sockets[0].close();
			expect(sockets[0].sent).toEqual([
				{
					method: 'subscribe',
					req_id: expect.any(Number),
					params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440, snapshot: true }
				},
				{ method: 'unsubscribe', params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440 } }
			]);
		} finally {
			await first.cancel();
			await second.cancel();
			vi.useRealTimers();
		}
	}
);

it('retains a channel during a 5s grace period, then clears its cache and closes the idle socket', async () => {
	const { get, sockets } = setup();
	const first = get('?tf=1H').body!.getReader();
	await first.read();
	sockets[0].open();
	await first.read();
	sockets[0].emit('message', { data: ohlcFrame() });
	const latest = await readFrame(first);
	await first.cancel();
	vi.advanceTimersByTime(4_999);
	expect(sockets[0].sent).toHaveLength(1);
	expect(sockets[0].readyState).toBe(1);
	const replacement = get('?tf=1H').body!.getReader();
	await replacement.read();
	expect(await readFrame(replacement)).toBe(latest);
	vi.advanceTimersByTime(1);
	expect(sockets[0].sent).toHaveLength(1);
	await replacement.cancel();
	vi.advanceTimersByTime(5_000);
	expect(sockets[0].sent).toEqual([
		{
			method: 'subscribe',
			req_id: expect.any(Number),
			params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 60, snapshot: true }
		},
		{ method: 'unsubscribe', params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 60 } }
	]);
	expect(sockets[0].readyState).toBe(3);
	vi.advanceTimersByTime(60_000);
	expect(sockets).toHaveLength(1);
	const fresh = get('?tf=1H').body!.getReader();
	expect(await readFrame(fresh)).toBe('event: status\ndata: "reconnecting"\n\n');
	expect(sockets).toHaveLength(2);
	sockets[1].open();
	await fresh.read();
	vi.advanceTimersByTime(15_000);
	expect(await readFrame(fresh)).toBe(': keepalive\n\n');
	await fresh.cancel();
});

it('keeps SSE streams open through exponential reconnects, escalates after three failures, and recovers every channel', async () => {
	const { get, sockets } = setup();
	const btc = get('?tf=1H').body!.getReader();
	const eth = get('?instrument=KRAKEN:ETH/USD&tf=4H').body!.getReader();
	await btc.read();
	await eth.read();
	sockets[0].open();
	await btc.read();
	await eth.read();
	sockets[0].close();
	expect(await readFrame(btc)).toBe('event: status\ndata: "reconnecting"\n\n');
	expect(await readFrame(eth)).toBe('event: status\ndata: "reconnecting"\n\n');
	for (const [index, delay] of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000].entries()) {
		vi.advanceTimersByTime(delay - 1);
		expect(sockets).toHaveLength(index + 1);
		vi.advanceTimersByTime(1);
		expect(sockets).toHaveLength(index + 2);
		if (index < 6) sockets[index + 1].close();
		if (index === 2) {
			expect(await readFrame(btc)).toBe('event: status\ndata: "stale"\n\n');
			expect(await readFrame(eth)).toBe('event: status\ndata: "stale"\n\n');
		}
	}
	sockets[7].open();
	// Ignore keepalives accumulated during the outage.
	for (const reader of [btc, eth]) {
		let frame;
		do {
			frame = await readFrame(reader);
		} while (frame === ': keepalive\n\n');
		expect(frame).toBe('event: status\ndata: "live"\n\n');
	}
	expect(sockets[7].sent).toEqual([
		{
			method: 'subscribe',
			req_id: expect.any(Number),
			params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 60, snapshot: true }
		},
		{
			method: 'subscribe',
			req_id: expect.any(Number),
			params: { channel: 'ohlc', symbol: ['ETH/USD'], interval: 240, snapshot: true }
		}
	]);
	sockets[7].emit('message', { data: ohlcFrame('ETH/USD', 240) });
	expect(await readFrame(eth)).toContain('"instrument":"KRAKEN:ETH/USD"');
	sockets[7].close();
	expect(await readFrame(btc)).toBe('event: status\ndata: "reconnecting"\n\n');
	vi.advanceTimersByTime(999);
	expect(sockets).toHaveLength(8);
	vi.advanceTimersByTime(1);
	expect(sockets).toHaveLength(9);
	await Promise.all([btc.cancel(), eth.cancel()]);
	vi.advanceTimersByTime(60_000);
	expect(sockets[8].readyState).toBe(3);
	expect(sockets).toHaveLength(9);
});

it('isolates a rejected Pair and interval, keeps it stale across recovery, and allows a fresh subscription after teardown', async () => {
	const { get, sockets } = setup();
	const rejected = get('?instrument=KRAKEN:ETH/USD&tf=1H').body!.getReader();
	const healthy = get('?instrument=KRAKEN:ETH/USD&tf=4H').body!.getReader();
	await rejected.read();
	await healthy.read();
	sockets[0].open();
	await rejected.read();
	await healthy.read();
	sockets[0].emit('message', {
		data: JSON.stringify({
			method: 'subscribe',
			success: false,
			result: { channel: 'ohlc', symbol: 'ETH/USD', interval: 60 },
			error: 'Unsupported pair'
		})
	});
	vi.advanceTimersByTime(15_000);
	expect(await readFrame(rejected)).toBe('event: status\ndata: "stale"\n\n');
	expect(await readFrame(healthy)).toBe(': keepalive\n\n');
	await rejected.read(); // keepalive
	const late = get('?instrument=KRAKEN:ETH/USD&tf=1H').body!.getReader();
	expect(await readFrame(late)).toBe('event: status\ndata: "stale"\n\n');
	expect(sockets[0].sent).toHaveLength(2);
	sockets[0].close();
	expect(await readFrame(healthy)).toBe('event: status\ndata: "reconnecting"\n\n');
	vi.advanceTimersByTime(1_000);
	sockets[1].open();
	expect(await readFrame(healthy)).toBe('event: status\ndata: "live"\n\n');
	expect(sockets[1].sent).toHaveLength(1);
	expect(sockets[1].sent[0]).toMatchObject({ params: { symbol: ['ETH/USD'], interval: 240 } });
	sockets[1].emit('message', { data: ohlcFrame('ETH/USD', 240) });
	expect(await readFrame(healthy)).toContain('"timeframe":"4H"');
	vi.advanceTimersByTime(14_000);
	expect(await readFrame(rejected)).toBe(': keepalive\n\n');
	await Promise.all([rejected.cancel(), late.cancel()]);
	vi.advanceTimersByTime(5_000);
	const fresh = get('?instrument=KRAKEN:ETH/USD&tf=1H').body!.getReader();
	expect(await readFrame(fresh)).toBe('event: status\ndata: "live"\n\n');
	expect(sockets[1].sent.at(-1)).toMatchObject({
		method: 'subscribe',
		req_id: expect.any(Number),
		params: { symbol: ['ETH/USD'], interval: 60 }
	});
	await Promise.all([fresh.cancel(), healthy.cancel()]);
});

it('correlates rejection acknowledgements without a result to the original subscription request', async () => {
	const { get, sockets } = setup();
	const rejected = get('?instrument=KRAKEN:BAD/USD&tf=1H').body!.getReader();
	const healthy = get('?tf=1H').body!.getReader();
	await rejected.read();
	await healthy.read();
	sockets[0].open();
	await rejected.read();
	await healthy.read();
	const request = sockets[0].sent[0] as { req_id: number };
	expect(request.req_id).toEqual(expect.any(Number));
	for (const message of [
		{ method: 'unsubscribe', success: false, req_id: request.req_id },
		{ method: 'subscribe', success: false, req_id: -1 },
		{ method: 'subscribe', success: false }
	])
		sockets[0].emit('message', { data: JSON.stringify(message) });
	vi.advanceTimersByTime(15_000);
	expect(await readFrame(rejected)).toBe(': keepalive\n\n');
	sockets[0].emit('message', {
		data: JSON.stringify({
			method: 'subscribe',
			success: false,
			req_id: request.req_id,
			error: 'Currency pair not supported'
		})
	});
	expect(await readFrame(rejected)).toBe('event: status\ndata: "stale"\n\n');
	expect(await readFrame(healthy)).toBe(': keepalive\n\n');
	await Promise.all([rejected.cancel(), healthy.cancel()]);
});

it('retries an initial connection failure after 1s and cancels pending recovery when the final SSE client leaves', async () => {
	const sockets: FakeWebSocket[] = [];
	let attempts = 0;
	const hub = createKrakenLiveHub({
		webSocketFactory: (url) => {
			attempts += 1;
			if (attempts === 1) throw new Error('Network unavailable');
			const socket = new FakeWebSocket(url);
			sockets.push(socket);
			return socket;
		}
	});
	const registry = createDefaultProviderRegistry({ krakenLiveHub: hub });
	const get = () =>
		handleGetLive(
			new URL('http://localhost/api/live'),
			new AbortController().signal,
			registry
		).body!.getReader();
	const reader = get();
	expect(await readFrame(reader)).toBe('event: status\ndata: "reconnecting"\n\n');
	vi.advanceTimersByTime(999);
	expect(sockets).toHaveLength(0);
	vi.advanceTimersByTime(1);
	expect(sockets).toHaveLength(1);
	// Three failed reconnects leave the next retry outside the teardown grace period.
	sockets[0].close();
	vi.advanceTimersByTime(2_000);
	sockets[1].close();
	vi.advanceTimersByTime(4_000);
	sockets[2].close();
	expect(await readFrame(reader)).toBe('event: status\ndata: "stale"\n\n');
	await reader.cancel();
	vi.advanceTimersByTime(60_000);
	expect(attempts).toBe(4);
	const fresh = get();
	expect(await readFrame(fresh)).toBe('event: status\ndata: "reconnecting"\n\n');
	expect(sockets).toHaveLength(4);
	sockets[3].open();
	expect(await readFrame(fresh)).toBe('event: status\ndata: "live"\n\n');
	await fresh.cancel();
});

describe('GET /api/live Alpaca US Stock WebSocket Hub & Clock status', () => {
	function setupAlpaca(
		options: {
			isOpen?: boolean;
			dataFeed?: 'delayed_sip' | 'sip' | 'iex';
			maxSymbols?: number;
			clockFailure?: boolean;
		} = {}
	) {
		vi.setSystemTime(new Date('2025-01-21T15:00:00Z'));
		const isOpen = options.isOpen ?? true;
		const dataFeed = options.dataFeed ?? 'delayed_sip';
		const krakenSockets: FakeWebSocket[] = [];
		const alpacaSockets: FakeWebSocket[] = [];

		const fetchImpl = vi.fn<FetchFn>().mockImplementation(() => {
			if (options.clockFailure) {
				return Promise.resolve(new Response('upstream error', { status: 503 }));
			}
			return Promise.resolve(
				new Response(
					JSON.stringify({
						timestamp: '2025-01-21T10:00:00-05:00',
						is_open: isOpen,
						next_open: '2025-01-22T09:30:00-05:00',
						next_close: '2025-01-21T16:00:00-05:00'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const krakenHub = createKrakenLiveHub({
			webSocketFactory: (url) => {
				const socket = new FakeWebSocket(url);
				krakenSockets.push(socket);
				return socket;
			}
		});

		const registry = createDefaultProviderRegistry({
			krakenLiveHub: krakenHub,
			alpacaConfig: createAlpacaConfig({
				apiKeyId: 'PKTEST',
				apiSecretKey: 'SECRET',
				dataFeed,
				paper: true
			}),
			alpacaWebSocketFactory: (url) => {
				const socket = new FakeWebSocket(url);
				alpacaSockets.push(socket);
				return socket;
			},
			alpacaMaxSymbols: options.maxSymbols,
			fetch: fetchImpl
		});

		return {
			fetchImpl,
			krakenSockets,
			alpacaSockets,
			get: (query: string, signal = new AbortController().signal) =>
				handleGetLive(new URL(`http://localhost/api/live${query}`), signal, registry)
		};
	}

	function authenticateAlpaca(ws: FakeWebSocket) {
		ws.open();
		ws.emit('message', { data: JSON.stringify([{ T: 'success', msg: 'connected' }]) });
		ws.emit('message', { data: JSON.stringify([{ T: 'success', msg: 'authenticated' }]) });
	}

	function acknowledgeAlpaca(
		ws: FakeWebSocket,
		state: {
			bars?: string[];
			updatedBars?: string[];
			dailyBars?: string[];
		}
	) {
		ws.emit('message', {
			data: JSON.stringify([
				{ T: 'subscription', bars: [], updatedBars: [], dailyBars: [], ...state }
			])
		});
	}

	it.each([
		{ isOpen: false, dataFeed: 'delayed_sip', expected: 'market_closed' },
		{ isOpen: true, dataFeed: 'delayed_sip', expected: 'delayed' },
		{ isOpen: true, dataFeed: 'sip', expected: 'live' },
		{ isOpen: true, dataFeed: 'iex', expected: 'live' }
	] as const)(
		'emits "$expected" for US stock streams when is_open=$isOpen and feed=$dataFeed',
		async ({ isOpen, dataFeed, expected }) => {
			const { get, fetchImpl, alpacaSockets } = setupAlpaca({ isOpen, dataFeed });

			const response = get('?instrument=NASDAQ:AAPL&tf=1D');
			expect(response.status).toBe(200);
			const reader = response.body!.getReader();
			try {
				if (!isOpen) {
					expect(await readFrame(reader)).toBe('event: status\ndata: "market_closed"\n\n');
					expect(alpacaSockets).toHaveLength(0);
				} else {
					expect(await readFrame(reader)).toBe('event: status\ndata: "reconnecting"\n\n');
					expect(alpacaSockets).toHaveLength(1);
					expect(alpacaSockets[0].url).toBe(`wss://stream.data.alpaca.markets/v2/${dataFeed}`);
					authenticateAlpaca(alpacaSockets[0]);
					acknowledgeAlpaca(alpacaSockets[0], { dailyBars: ['AAPL'] });
					expect(await readFrame(reader)).toBe(
						`event: status\ndata: ${JSON.stringify(expected)}\n\n`
					);
					expect(alpacaSockets[0].sent).toEqual([
						{ action: 'auth', key: 'PKTEST', secret: 'SECRET' },
						{ action: 'subscribe', dailyBars: ['AAPL'] }
					]);
				}
			} finally {
				await reader.cancel();
			}
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(fetchImpl).toHaveBeenCalledWith(
				'https://paper-api.alpaca.markets/v2/clock',
				expect.anything()
			);
		}
	);

	it('emits "stale" when the Alpaca /v2/clock request fails without opening a WebSocket', async () => {
		const { get, alpacaSockets } = setupAlpaca({ clockFailure: true });
		const reader = get('?instrument=NYSE:BRK.B&tf=1H').body!.getReader();
		try {
			expect(await readFrame(reader)).toBe('event: status\ndata: "stale"\n\n');
			expect(alpacaSockets).toHaveLength(0);
		} finally {
			await reader.cancel();
		}
	});

	it('aggregates Alpaca bars/updatedBars and dailyBars server-side across all 5 Timeframes into SSE ohlc events', async () => {
		const { get, alpacaSockets } = setupAlpaca({ isOpen: true, dataFeed: 'delayed_sip' });

		const r1H = get('?instrument=NASDAQ:AAPL&tf=1H').body!.getReader();
		const r4H = get('?instrument=NASDAQ:AAPL&tf=4H').body!.getReader();
		const r1D = get('?instrument=NASDAQ:AAPL&tf=1D').body!.getReader();
		const r1W = get('?instrument=NASDAQ:AAPL&tf=1W').body!.getReader();
		const r1M = get('?instrument=NASDAQ:AAPL&tf=1M').body!.getReader();

		try {
			// Drain initial reconnecting statuses
			for (const r of [r1H, r4H, r1D, r1W, r1M]) {
				expect(await readFrame(r)).toBe('event: status\ndata: "reconnecting"\n\n');
			}
			// Single shared WebSocket for all 5 timeframes
			expect(alpacaSockets).toHaveLength(1);
			authenticateAlpaca(alpacaSockets[0]);
			acknowledgeAlpaca(alpacaSockets[0], { bars: ['AAPL'], updatedBars: ['AAPL'] });
			acknowledgeAlpaca(alpacaSockets[0], {
				bars: ['AAPL'],
				updatedBars: ['AAPL'],
				dailyBars: ['AAPL']
			});
			for (const r of [r1H, r4H, r1D, r1W, r1M]) {
				expect(await readFrame(r)).toBe('event: status\ndata: "delayed"\n\n');
			}
			expect(alpacaSockets[0].sent.slice(1)).toEqual([
				{ action: 'subscribe', bars: ['AAPL'], updatedBars: ['AAPL'] },
				{ action: 'subscribe', dailyBars: ['AAPL'] }
			]);

			// Push 1-minute bar + updatedBar -> updates 1H and 4H
			alpacaSockets[0].emit('message', {
				data: JSON.stringify([
					{
						T: 'b',
						S: 'AAPL',
						o: 200,
						h: 202,
						l: 199,
						c: 201,
						v: 1000,
						t: '2025-01-21T15:00:00Z'
					},
					{
						T: 'u',
						S: 'AAPL',
						o: 200,
						h: 203,
						l: 199,
						c: 202.5,
						v: 1500,
						t: '2025-01-21T15:00:00Z'
					}
				])
			});

			const frame1H = await readFrame(r1H);
			expect(frame1H).toContain('event: ohlc\n');
			expect(frame1H).toContain(`"openTime":${Date.UTC(2025, 0, 21, 15, 0, 0) / 1000}`);
			expect(frame1H).toContain('"timeframe":"1H"');
			expect(frame1H).toContain('"close":202.5');
			expect(frame1H).toContain('"volume":1500');

			const frame4H = await readFrame(r4H);
			expect(frame4H).toContain(`"openTime":${Date.UTC(2025, 0, 21, 12, 0, 0) / 1000}`);
			expect(frame4H).toContain('"timeframe":"4H"');
			expect(frame4H).toContain('"volume":1500');

			// Push two dailyBars across two days -> updates 1D, 1W, 1M
			alpacaSockets[0].emit('message', {
				data: JSON.stringify([
					{
						T: 'd',
						S: 'AAPL',
						o: 198,
						h: 204,
						l: 197,
						c: 203,
						v: 100_000,
						t: '2025-01-21T05:00:00Z'
					},
					{
						T: 'd',
						S: 'AAPL',
						o: 203,
						h: 208,
						l: 202,
						c: 207,
						v: 120_000,
						t: '2025-01-22T05:00:00Z'
					}
				])
			});

			const frame1D = await readFrame(r1D);
			expect(frame1D).toContain('"timeframe":"1D"');
			expect(frame1D).toContain(`"openTime":${Date.UTC(2025, 0, 22, 5, 0, 0) / 1000}`);
			expect(frame1D).toContain('"volume":120000');

			const frame1W = await readFrame(r1W);
			expect(frame1W).toContain('"timeframe":"1W"');
			expect(frame1W).toContain(`"openTime":${Date.UTC(2025, 0, 20, 5, 0, 0) / 1000}`);
			expect(frame1W).toContain('"volume":220000');

			const frame1M = await readFrame(r1M);
			expect(frame1M).toContain('"timeframe":"1M"');
			expect(frame1M).toContain(`"openTime":${Date.UTC(2025, 0, 1, 0, 0, 0) / 1000}`);
			expect(frame1M).toContain('"volume":220000');
		} finally {
			await Promise.all([r1H.cancel(), r4H.cancel(), r1D.cancel(), r1W.cancel(), r1M.cancel()]);
		}
	});

	it('evicts idle grace-period symbols at the symbol cap and surfaces 405 limit rejections as stale over SSE', async () => {
		const { get, alpacaSockets } = setupAlpaca({
			isOpen: true,
			dataFeed: 'delayed_sip',
			maxSymbols: 2
		});

		const aapl = get('?instrument=NASDAQ:AAPL&tf=1H').body!.getReader();
		const msft = get('?instrument=NASDAQ:MSFT&tf=1D').body!.getReader();
		try {
			await aapl.read();
			await msft.read();
			authenticateAlpaca(alpacaSockets[0]);
			acknowledgeAlpaca(alpacaSockets[0], { bars: ['AAPL'], updatedBars: ['AAPL'] });
			await aapl.read();
			alpacaSockets[0].emit('message', {
				data: JSON.stringify([
					{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: ['MSFT'] }
				])
			});

			await msft.read();

			// AAPL enters 5s idle grace period; subscribing NVDA immediately evicts AAPL
			await aapl.cancel();
			vi.advanceTimersByTime(1_000);
			const nvda = get('?instrument=NASDAQ:NVDA&tf=1H').body!.getReader();
			expect(await readFrame(nvda)).toBe('event: status\ndata: "reconnecting"\n\n');
			acknowledgeAlpaca(alpacaSockets[0], { dailyBars: ['MSFT'] });
			expect(alpacaSockets[0].sent.slice(-2)).toEqual([
				{ action: 'unsubscribe', bars: ['AAPL'], updatedBars: ['AAPL'] },
				{ action: 'subscribe', bars: ['NVDA'], updatedBars: ['NVDA'] }
			]);
			alpacaSockets[0].emit('message', {
				data: JSON.stringify([
					{ T: 'subscription', bars: ['NVDA'], updatedBars: ['NVDA'], dailyBars: ['MSFT'] }
				])
			});

			expect(await readFrame(nvda)).toBe('event: status\ndata: "delayed"\n\n');

			// Cap full with active MSFT + NVDA; TSLA receives 405 -> stale over SSE
			const tsla = get('?instrument=NASDAQ:TSLA&tf=1H').body!.getReader();
			expect(await readFrame(tsla)).toBe('event: status\ndata: "reconnecting"\n\n');
			alpacaSockets[0].emit('message', {
				data: JSON.stringify([{ T: 'error', code: 405, msg: 'symbol limit exceeded' }])
			});
			expect(await readFrame(tsla)).toBe('event: status\ndata: "stale"\n\n');

			await Promise.all([nvda.cancel(), tsla.cancel()]);
		} finally {
			await msft.cancel();
		}
	});

	it('reconnects Alpaca WS with exponential backoff and recovers SSE stream after outage', async () => {
		const { get, alpacaSockets } = setupAlpaca({ isOpen: true, dataFeed: 'delayed_sip' });
		const reader = get('?instrument=ARCA:SPY&tf=1D').body!.getReader();
		try {
			expect(await readFrame(reader)).toBe('event: status\ndata: "reconnecting"\n\n');
			authenticateAlpaca(alpacaSockets[0]);
			acknowledgeAlpaca(alpacaSockets[0], { dailyBars: ['SPY'] });
			expect(await readFrame(reader)).toBe('event: status\ndata: "delayed"\n\n');

			alpacaSockets[0].close();
			expect(await readFrame(reader)).toBe('event: status\ndata: "reconnecting"\n\n');

			for (const [index, delay] of [1_000, 2_000, 4_000, 8_000].entries()) {
				vi.advanceTimersByTime(delay);
				expect(alpacaSockets).toHaveLength(index + 2);
				if (index < 3) alpacaSockets[index + 1].close();
				if (index === 2) {
					expect(await readFrame(reader)).toBe('event: status\ndata: "stale"\n\n');
				}
			}

			authenticateAlpaca(alpacaSockets[4]);
			acknowledgeAlpaca(alpacaSockets[4], { dailyBars: ['SPY'] });
			let frame: string;
			do {
				frame = await readFrame(reader);
			} while (frame === ': keepalive\n\n');
			expect(frame).toBe('event: status\ndata: "delayed"\n\n');
		} finally {
			await reader.cancel();
		}
	});

	it('cleanly tears down Kraken subscriptions when switching to Alpaca US Stocks and vice versa', async () => {
		const { get, krakenSockets, alpacaSockets } = setupAlpaca({
			isOpen: true,
			dataFeed: 'delayed_sip'
		});

		const krakenStream = get('?instrument=KRAKEN:BTC/USD&tf=1H').body!.getReader();
		expect(await readFrame(krakenStream)).toBe('event: status\ndata: "reconnecting"\n\n');
		krakenSockets[0].open();
		expect(await readFrame(krakenStream)).toBe('event: status\ndata: "live"\n\n');

		// Switch to Alpaca US Stock: cancel Kraken SSE, open Alpaca SSE
		await krakenStream.cancel();
		const alpacaStream = get('?instrument=NASDAQ:AAPL&tf=1H').body!.getReader();
		expect(await readFrame(alpacaStream)).toBe('event: status\ndata: "reconnecting"\n\n');
		authenticateAlpaca(alpacaSockets[0]);
		acknowledgeAlpaca(alpacaSockets[0], { bars: ['AAPL'], updatedBars: ['AAPL'] });
		expect(await readFrame(alpacaStream)).toBe('event: status\ndata: "delayed"\n\n');

		// After 5s grace period, Kraken unsubscribes & closes while Alpaca stays active
		vi.advanceTimersByTime(5_000);
		expect(krakenSockets[0].readyState).toBe(3);
		expect(alpacaSockets[0].readyState).toBe(1);

		alpacaSockets[0].emit('message', {
			data: JSON.stringify([
				{
					T: 'b',
					S: 'AAPL',
					o: 210,
					h: 211,
					l: 209,
					c: 210.5,
					v: 500,
					t: '2025-01-21T15:05:00Z'
				}
			])
		});
		expect(await readFrame(alpacaStream)).toContain('"instrument":"NASDAQ:AAPL"');

		await alpacaStream.cancel();
		vi.advanceTimersByTime(5_000);
		expect(alpacaSockets[0].readyState).toBe(3);
	});
});
