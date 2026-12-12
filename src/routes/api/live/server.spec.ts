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
				`event: ohlc\ndata: [{"instrument":"KRAKEN:ETH/USD","timeframe":"${tf}","openTime":1704067200,"open":100,"high":120,"low":90,"close":110,"volume":5}]\n\n`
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

describe('GET /api/live Alpaca US Market Clock status', () => {
	it.each([
		{ isOpen: false, dataFeed: 'delayed_sip', expected: 'market_closed' },
		{ isOpen: true, dataFeed: 'delayed_sip', expected: 'delayed' },
		{ isOpen: true, dataFeed: 'sip', expected: 'live' },
		{ isOpen: true, dataFeed: 'iex', expected: 'live' }
	] as const)(
		'emits "$expected" for US stock streams when is_open=$isOpen and feed=$dataFeed',
		async ({ isOpen, dataFeed, expected }) => {
			vi.setSystemTime(new Date('2025-01-21T15:00:00Z'));
			const fetchImpl = vi.fn<FetchFn>().mockResolvedValue(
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
			const registry = createDefaultProviderRegistry({
				alpacaConfig: createAlpacaConfig({
					apiKeyId: 'PKTEST',
					apiSecretKey: 'SECRET',
					dataFeed,
					paper: true
				}),
				fetch: fetchImpl
			});

			const response = handleGetLive(
				new URL('http://localhost/api/live?instrument=NASDAQ:AAPL&tf=1D'),
				new AbortController().signal,
				registry
			);
			expect(response.status).toBe(200);
			const reader = response.body!.getReader();
			try {
				expect(await readFrame(reader)).toBe(
					`event: status\ndata: ${JSON.stringify(expected)}\n\n`
				);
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

	it('emits "stale" when the Alpaca /v2/clock request fails', async () => {
		const fetchImpl = vi
			.fn<FetchFn>()
			.mockResolvedValue(new Response('upstream error', { status: 503 }));
		const registry = createDefaultProviderRegistry({
			alpacaConfig: createAlpacaConfig({
				apiKeyId: 'PKTEST',
				apiSecretKey: 'SECRET',
				dataFeed: 'delayed_sip',
				paper: true
			}),
			fetch: fetchImpl
		});

		const response = handleGetLive(
			new URL('http://localhost/api/live?instrument=NYSE:BRK.B&tf=1H'),
			new AbortController().signal,
			registry
		);
		const reader = response.body!.getReader();
		try {
			expect(await readFrame(reader)).toBe('event: status\ndata: "stale"\n\n');
		} finally {
			await reader.cancel();
		}
	});
});
