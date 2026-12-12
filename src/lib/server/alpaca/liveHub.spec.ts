import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type { ProviderLiveStatus } from '#lib/server/providers/types.ts';
import type { AlpacaClockSnapshot, AlpacaMarketClock } from './clock';
import { resolveAlpacaMarketStatus } from './clock';
import { createAlpacaConfig, type AlpacaDataFeed } from './config';
import { createAlpacaLiveHub } from './liveHub';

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
	sendMessage(payload: unknown) {
		this.emit('message', { data: JSON.stringify(payload) });
	}
	authenticate() {
		this.open();
		this.sendMessage([{ T: 'success', msg: 'connected' }]);
		this.sendMessage([{ T: 'success', msg: 'authenticated' }]);
	}
}

function createFakeClock(
	initial: Partial<AlpacaClockSnapshot>,
	dataFeed: AlpacaDataFeed = 'delayed_sip'
) {
	let snapshot: AlpacaClockSnapshot = {
		isOpen: true,
		timestampMs: Date.UTC(2025, 0, 21, 15, 0, 0),
		nextOpenMs: Date.UTC(2025, 0, 22, 14, 30, 0),
		nextCloseMs: Date.UTC(2025, 0, 21, 21, 0, 0),
		...initial
	};
	let failWith: Error | null = null;

	const clock: AlpacaMarketClock = {
		getClock() {
			if (failWith) return Promise.reject(failWith);
			return Promise.resolve(snapshot);
		},
		async getMarketStatus() {
			const current = await clock.getClock();
			return resolveAlpacaMarketStatus(current.isOpen, dataFeed);
		},
		clearCache() {}
	};

	return {
		clock,
		setSnapshot(next: Partial<AlpacaClockSnapshot>) {
			snapshot = { ...snapshot, ...next };
		},
		setError(err: Error | null) {
			failWith = err;
		}
	};
}

async function flushMicrotasks() {
	await Promise.resolve();
	await Promise.resolve();
}

function setupHub(
	options: {
		dataFeed?: AlpacaDataFeed;
		isOpen?: boolean;
		maxSymbols?: number;
		clockError?: Error;
		nextCloseMs?: number;
		nextOpenMs?: number;
	} = {}
) {
	const dataFeed = options.dataFeed ?? 'delayed_sip';
	const config = createAlpacaConfig({
		apiKeyId: 'PK_KEY',
		apiSecretKey: 'SECRET_KEY',
		dataFeed,
		paper: true
	})!;
	const fakeClock = createFakeClock(
		{
			isOpen: options.isOpen ?? true,
			...(options.nextCloseMs !== undefined ? { nextCloseMs: options.nextCloseMs } : {}),
			...(options.nextOpenMs !== undefined ? { nextOpenMs: options.nextOpenMs } : {})
		},
		dataFeed
	);
	if (options.clockError) fakeClock.setError(options.clockError);

	const sockets: FakeWebSocket[] = [];
	const hub = createAlpacaLiveHub({
		config,
		clock: fakeClock.clock,
		maxSymbols: options.maxSymbols,
		webSocketFactory: (url) => {
			const ws = new FakeWebSocket(url);
			sockets.push(ws);
			return ws;
		}
	});

	return { hub, sockets, fakeClock };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2025-01-21T15:00:00Z'));
});

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
});

describe('createAlpacaLiveHub', () => {
	it('recovers when a pending acknowledgement removes an already confirmed feed', async () => {
		const { hub, sockets } = setupHub();
		const statuses: ProviderLiveStatus[] = [];
		hub.subscribe('NASDAQ:AAPL', '1H', { onStatusChange: (s) => statuses.push(s), onUpdate() {} });
		hub.subscribe('NASDAQ:MSFT', '1D', { onStatusChange() {}, onUpdate() {} });
		await flushMicrotasks();
		sockets[0].authenticate();
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: [] }
		]);
		expect(statuses.at(-1)).toBe('delayed');
		sockets[0].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['MSFT'] }]);
		expect(sockets[0].readyState).toBe(3);
		expect(statuses.at(-1)).toBe('reconnecting');
		vi.advanceTimersByTime(2_000);
		expect(sockets).toHaveLength(2);
	});

	it('times out missing acknowledgements, escalates authenticated failures, and recovers only on confirmation', async () => {
		const { hub, sockets } = setupHub();
		const statuses: ProviderLiveStatus[] = [];
		hub.subscribe('NASDAQ:AAPL', '1H', { onStatusChange: (s) => statuses.push(s), onUpdate() {} });
		await flushMicrotasks();
		for (const [index, backoff] of [2_000, 4_000, 8_000].entries()) {
			sockets[index].authenticate();
			vi.advanceTimersByTime(9_999);
			expect(sockets[index].readyState).toBe(1);
			vi.advanceTimersByTime(1);
			expect(sockets[index].readyState).toBe(3);
			expect(statuses.at(-1)).toBe(index === 2 ? 'stale' : 'reconnecting');
			vi.advanceTimersByTime(backoff - 1);
			expect(sockets).toHaveLength(index + 1);
			vi.advanceTimersByTime(1);
			expect(sockets).toHaveLength(index + 2);
		}
		sockets[3].authenticate();
		expect(statuses.at(-1)).toBe('stale');
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: [] }
		]);
		expect(statuses.at(-1)).toBe('stale');
		sockets[3].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: [] }
		]);
		expect(statuses.at(-1)).toBe('delayed');
		sockets[3].close();
		vi.advanceTimersByTime(1_000);
		expect(sockets).toHaveLength(5);
	});

	it('serializes subscriptions so rejection affects one feed and the next feed can succeed', async () => {
		const { hub, sockets } = setupHub();
		const intraday: ProviderLiveStatus[] = [];
		const sibling: ProviderLiveStatus[] = [];
		const daily: ProviderLiveStatus[] = [];
		hub.subscribe('NASDAQ:TSLA', '1H', {
			onStatusChange: (s) => intraday.push(s),
			onUpdate() {}
		});
		hub.subscribe('NASDAQ:TSLA', '4H', {
			onStatusChange: (s) => sibling.push(s),
			onUpdate() {}
		});
		hub.subscribe('NASDAQ:MSFT', '1D', {
			onStatusChange: (s) => daily.push(s),
			onUpdate() {}
		});
		await flushMicrotasks();
		sockets[0].authenticate();
		expect(sockets[0].sent).toEqual([
			{ action: 'auth', key: 'PK_KEY', secret: 'SECRET_KEY' },
			{ action: 'subscribe', bars: ['TSLA'], updatedBars: ['TSLA'] }
		]);
		expect(daily.at(-1)).toBe('reconnecting');
		sockets[0].sendMessage([{ T: 'error', code: 405, msg: 'symbol limit exceeded' }]);
		expect([intraday.at(-1), sibling.at(-1), daily.at(-1)]).toEqual([
			'stale',
			'stale',
			'reconnecting'
		]);
		expect(sockets[0].sent.at(-1)).toEqual({ action: 'subscribe', dailyBars: ['MSFT'] });
		sockets[0].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['MSFT'] }]);
		expect(daily.at(-1)).toBe('delayed');
		expect(intraday.at(-1)).toBe('stale');
	});

	it.each([
		['1H', '4H'],
		['4H', '1H']
	] as const)('shares rejection between %s and %s and later subscribers', async (first, second) => {
		const { hub, sockets } = setupHub();
		const daily: ProviderLiveStatus[] = [];
		hub.subscribe('NASDAQ:TSLA', '1D', {
			onStatusChange: (s) => daily.push(s),
			onUpdate: () => {}
		});
		await flushMicrotasks();
		sockets[0].authenticate();
		sockets[0].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['TSLA'] }]);
		const statuses1: ProviderLiveStatus[] = [];
		const statuses2: ProviderLiveStatus[] = [];
		hub.subscribe('NASDAQ:TSLA', first, {
			onStatusChange: (s) => statuses1.push(s),
			onUpdate: () => {}
		});
		hub.subscribe('NASDAQ:TSLA', second, {
			onStatusChange: (s) => statuses2.push(s),
			onUpdate: () => {}
		});
		sockets[0].sendMessage([{ T: 'error', code: 405, msg: 'symbol limit exceeded' }]);
		expect([statuses1.at(-1), statuses2.at(-1), daily.at(-1)]).toEqual([
			'stale',
			'stale',
			'delayed'
		]);
		const late: ProviderLiveStatus[] = [];
		const sentBeforeJoining = sockets[0].sent.length;
		hub.subscribe('NASDAQ:TSLA', second, {
			onStatusChange: (s) => late.push(s),
			onUpdate: () => {}
		});
		expect(late).toEqual(['stale']);
		expect(sockets[0].sent).toHaveLength(sentBeforeJoining);
	});

	it('connects lazily to the configured feed, authenticates, shares one WS across subscribers, and replays latest Forming Candle', async () => {
		const { hub, sockets } = setupHub({ dataFeed: 'delayed_sip' });
		expect(sockets).toHaveLength(0);

		const statuses1: ProviderLiveStatus[] = [];
		const updates1: LiveOhlcUpdate[][] = [];
		const unsub1 = hub.subscribe('NASDAQ:AAPL', '1H', {
			onStatusChange: (s) => statuses1.push(s),
			onUpdate: (u) => updates1.push(u)
		});

		await flushMicrotasks();
		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe('wss://stream.data.alpaca.markets/v2/delayed_sip');
		expect(statuses1).toEqual(['reconnecting']);

		sockets[0].authenticate();
		expect(sockets[0].sent).toEqual([
			{ action: 'auth', key: 'PK_KEY', secret: 'SECRET_KEY' },
			{ action: 'subscribe', bars: ['AAPL'], updatedBars: ['AAPL'] }
		]);
		expect(statuses1).toEqual(['reconnecting']);
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: [] }
		]);
		expect(statuses1).toEqual(['reconnecting', 'delayed']);

		sockets[0].sendMessage([
			{
				T: 'b',
				S: 'AAPL',
				o: 190,
				h: 191,
				l: 189.5,
				c: 190.5,
				v: 1000,
				t: '2025-01-21T15:00:00Z'
			},
			{
				T: 'u',
				S: 'AAPL',
				o: 190,
				h: 192,
				l: 189.5,
				c: 191.25,
				v: 1400,
				t: '2025-01-21T15:00:00Z'
			}
		]);

		expect(updates1).toHaveLength(1);
		expect(updates1[0]).toHaveLength(2);
		expect(updates1[0][1]).toEqual({
			instrument: 'NASDAQ:AAPL',
			volumeMode: 'total',
			timeframe: '1H',
			openTime: Date.UTC(2025, 0, 21, 15, 0, 0) / 1000,
			open: 190,
			high: 192,
			low: 189.5,
			close: 191.25,
			volume: 1400,
			partialVolume: true
		});

		// Second subscriber shares the same socket and receives replayed latest candle
		const statuses2: ProviderLiveStatus[] = [];
		const updates2: LiveOhlcUpdate[][] = [];
		const unsub2 = hub.subscribe('NASDAQ:AAPL', '1H', {
			onStatusChange: (s) => statuses2.push(s),
			onUpdate: (u) => updates2.push(u)
		});

		expect(sockets).toHaveLength(1);
		expect(statuses2).toEqual(['delayed']);
		expect(updates2).toEqual([[updates1[0][1]]]);

		unsub1();
		unsub2();
		vi.advanceTimersByTime(5_000);
		expect(sockets[0].sent.at(-1)).toEqual({
			action: 'unsubscribe',
			bars: ['AAPL'],
			updatedBars: ['AAPL']
		});
		expect(sockets[0].readyState).toBe(3);
	});

	it('emits market_closed without opening a WebSocket when US market is closed, and transitions cleanly at market close', async () => {
		const closed = setupHub({ dataFeed: 'delayed_sip', isOpen: false });
		const closedStatuses: ProviderLiveStatus[] = [];
		const unsubClosed = closed.hub.subscribe('NASDAQ:AAPL', '1D', {
			onStatusChange: (s) => closedStatuses.push(s),
			onUpdate: () => {}
		});
		await flushMicrotasks();
		expect(closedStatuses).toEqual(['market_closed']);
		expect(closed.sockets).toHaveLength(0);
		unsubClosed();

		// Open -> closed transition at nextCloseMs without emitting reconnecting or stale
		const openThenClose = setupHub({
			dataFeed: 'sip',
			isOpen: true,
			nextCloseMs: Date.UTC(2025, 0, 21, 15, 5, 0) // 5 minutes from now
		});
		const statuses: ProviderLiveStatus[] = [];
		const unsub = openThenClose.hub.subscribe('NASDAQ:AAPL', '1D', {
			onStatusChange: (s) => statuses.push(s),
			onUpdate: () => {}
		});
		await flushMicrotasks();
		openThenClose.sockets[0].authenticate();
		openThenClose.sockets[0].sendMessage([
			{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['AAPL'] }
		]);
		expect(statuses).toEqual(['reconnecting', 'live']);

		// Market closes at 15:05Z
		openThenClose.fakeClock.setSnapshot({
			isOpen: false,
			nextOpenMs: Date.UTC(2025, 0, 22, 14, 30, 0)
		});
		vi.advanceTimersByTime(5 * 60_000);
		await flushMicrotasks();

		expect(statuses).toEqual(['reconnecting', 'live', 'market_closed']);
		expect(openThenClose.sockets[0].readyState).toBe(3);
		// No reconnect attempt scheduled while market is closed
		vi.advanceTimersByTime(60_000);
		expect(openThenClose.sockets).toHaveLength(1);
		unsub();
	});

	it('actively evicts oldest idle grace-period symbols when reaching the symbol cap and surfaces 405 rejections as stale', async () => {
		const { hub, sockets } = setupHub({ dataFeed: 'delayed_sip', maxSymbols: 2 });

		const s1Statuses: ProviderLiveStatus[] = [];
		const s2Statuses: ProviderLiveStatus[] = [];
		const s3Statuses: ProviderLiveStatus[] = [];
		const s4Statuses: ProviderLiveStatus[] = [];

		const unsub1 = hub.subscribe('NASDAQ:AAPL', '1H', {
			onStatusChange: (s) => s1Statuses.push(s),
			onUpdate: () => {}
		});
		const unsub2 = hub.subscribe('NASDAQ:MSFT', '1D', {
			onStatusChange: (s) => s2Statuses.push(s),
			onUpdate: () => {}
		});
		await flushMicrotasks();
		sockets[0].authenticate();
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: [] }
		]);
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['AAPL'], updatedBars: ['AAPL'], dailyBars: ['MSFT'] }
		]);

		// AAPL becomes idle (in 5s grace period)
		unsub1();
		vi.advanceTimersByTime(1_000);

		// Subscribing to a 3rd symbol (NVDA) at cap=2 actively evicts idle AAPL first
		const unsub3 = hub.subscribe('NASDAQ:NVDA', '1H', {
			onStatusChange: (s) => s3Statuses.push(s),
			onUpdate: () => {}
		});
		expect(sockets[0].sent.at(-1)).toEqual({
			action: 'unsubscribe',
			bars: ['AAPL'],
			updatedBars: ['AAPL']
		});
		sockets[0].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['MSFT'] }]);
		expect(sockets[0].sent.slice(-2)).toEqual([
			{ action: 'unsubscribe', bars: ['AAPL'], updatedBars: ['AAPL'] },
			{ action: 'subscribe', bars: ['NVDA'], updatedBars: ['NVDA'] }
		]);
		sockets[0].sendMessage([
			{ T: 'subscription', bars: ['NVDA'], updatedBars: ['NVDA'], dailyBars: ['MSFT'] }
		]);

		// Now both MSFT and NVDA are active (cap=2, no idle symbols).
		// Subscribing to a 3rd active symbol (TSLA) triggers upstream 405 error -> only TSLA becomes stale.
		const unsub4 = hub.subscribe('NASDAQ:TSLA', '1H', {
			onStatusChange: (s) => s4Statuses.push(s),
			onUpdate: () => {}
		});
		sockets[0].sendMessage([{ T: 'error', code: 405, msg: 'symbol limit exceeded' }]);

		expect(s4Statuses.at(-1)).toBe('stale');
		expect(s2Statuses.at(-1)).toBe('delayed');
		expect(s3Statuses.at(-1)).toBe('delayed');

		unsub2();
		unsub3();
		unsub4();
	});

	it('reconnects with exponential backoff, escalates to stale after 3 failures, and re-authenticates on recovery', async () => {
		const { hub, sockets } = setupHub({ dataFeed: 'iex' });
		const statuses: ProviderLiveStatus[] = [];
		const unsub = hub.subscribe('ARCA:SPY', '1W', {
			onStatusChange: (s) => statuses.push(s),
			onUpdate: () => {}
		});
		await flushMicrotasks();
		sockets[0].authenticate();
		sockets[0].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['SPY'] }]);
		expect(statuses).toEqual(['reconnecting', 'live']);

		sockets[0].close();
		expect(statuses.at(-1)).toBe('reconnecting');

		for (const [index, delay] of [1_000, 2_000, 4_000, 8_000].entries()) {
			vi.advanceTimersByTime(delay - 1);
			expect(sockets).toHaveLength(index + 1);
			vi.advanceTimersByTime(1);
			expect(sockets).toHaveLength(index + 2);
			if (index < 3) sockets[index + 1].close();
			if (index === 2) {
				expect(statuses.at(-1)).toBe('stale');
			}
		}

		// Recovery on socket 4
		sockets[4].authenticate();
		sockets[4].sendMessage([{ T: 'subscription', bars: [], updatedBars: [], dailyBars: ['SPY'] }]);
		expect(statuses.at(-1)).toBe('live');
		expect(sockets[4].sent).toEqual([
			{ action: 'auth', key: 'PK_KEY', secret: 'SECRET_KEY' },
			{ action: 'subscribe', dailyBars: ['SPY'] }
		]);

		unsub();
	});
});
