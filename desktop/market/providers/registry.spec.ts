import { describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '../alpaca/config.ts';
import { createKrakenLiveHub } from '../kraken/liveHub.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { createDefaultProviderRegistry, createProviderRegistry } from './registry.ts';
import { createKrakenProvider } from './kraken.ts';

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

describe('ProviderRegistry', () => {
	it('resolves KRAKEN:* instruments to the Kraken provider and returns undefined for unregistered exchanges', () => {
		const registry = createDefaultProviderRegistry();
		const kraken = registry.resolveInstrument('KRAKEN:BTC/USD');

		expect(kraken?.provider).toBe('kraken');
		expect(kraken?.synthesizesMonthlyFromDaily).toBe(true);
		expect(registry.resolveInstrument('NASDAQ:AAPL')).toBeUndefined();
		expect(registry.resolveInstrument('INVALID')).toBeUndefined();
		expect(registry.listProviders().map((p) => p.provider)).toEqual(['kraken', 'okx']);
	});

	it('registers the Alpaca provider when alpacaConfig is provided and routes US stock exchanges to it', () => {
		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST'
		})!;
		const registry = createDefaultProviderRegistry({ alpacaConfig });

		expect(registry.listProviders().map((p) => p.provider)).toEqual(['kraken', 'okx', 'alpaca']);
		expect(registry.resolveInstrument('KRAKEN:BTC/USD')?.provider).toBe('kraken');

		const aapl = registry.resolveInstrument('NASDAQ:AAPL');
		expect(aapl?.provider).toBe('alpaca');
		expect(aapl?.synthesizesMonthlyFromDaily).toBe(false);
		expect(registry.resolveInstrument('NYSE:BRK.B')?.provider).toBe('alpaca');
		expect(registry.resolveInstrument('ARCA:SPY')?.provider).toBe('alpaca');
		expect(registry.resolveInstrument('BATS:CBOE')?.provider).toBe('alpaca');
		expect(registry.resolveInstrument('AMEX:VXX')?.provider).toBe('alpaca');
		expect(registry.resolveInstrument('BINANCE:BTC/USD')).toBeUndefined();
	});

	it('translates canonical Instrument + Timeframe live subscriptions to Kraken WS and emits canonical LiveOhlcUpdate', () => {
		const sockets: FakeWebSocket[] = [];
		const krakenLiveHub = createKrakenLiveHub({
			webSocketFactory: (url) => {
				const socket = new FakeWebSocket(url);
				sockets.push(socket);
				return socket;
			}
		});
		const registry = createProviderRegistry([createKrakenProvider({ liveHub: krakenLiveHub })]);
		const provider = registry.resolveInstrument('KRAKEN:BTC/USD')!;

		const updates: LiveOhlcUpdate[] = [];
		const statuses: string[] = [];
		const unsubscribe = provider.liveHub.subscribe('KRAKEN:BTC/USD', '1M', {
			onUpdate: (batch) => updates.push(...batch),
			onStatusChange: (status) => statuses.push(status)
		});

		expect(sockets).toHaveLength(1);
		sockets[0].open();
		expect(sockets[0].sent).toEqual([
			{
				method: 'subscribe',
				req_id: expect.any(Number),
				params: {
					channel: 'ohlc',
					symbol: ['BTC/USD'],
					interval: 1440,
					snapshot: true
				}
			}
		]);

		sockets[0].emit('message', {
			data: JSON.stringify({
				channel: 'ohlc',
				type: 'update',
				data: [
					{
						symbol: 'BTC/USD',
						interval: 1440,
						interval_begin: '2024-01-15T00:00:00Z',
						open: 42000,
						high: 43000,
						low: 41000,
						close: 42500,
						volume: 10
					}
				]
			})
		});

		expect(statuses).toEqual(['reconnecting', 'live']);
		expect(updates).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				volumeMode: 'daily',
				timeframe: '1M',
				openTime: 1705276800,
				open: 42000,
				high: 43000,
				low: 41000,
				close: 42500,
				volume: 10
			}
		]);

		unsubscribe();
		vi.restoreAllMocks();
	});
});

it.each([
	['1H', 'candle1H', '2024-02-29T23:00Z'],
	['4H', 'candle4H', '2024-02-29T20:00Z'],
	['1D', 'candle1Dutc', '2024-02-29'],
	['1W', 'candle1Wutc', '2024-02-26'],
	['1M', 'candle1Mutc', '2024-02-01']
] as const)(
	'streams native OKX %s snapshots before acknowledgement and ignores retired sockets',
	(timeframe, channel, date) => {
		const sockets: FakeWebSocket[] = [];
		const hub = createDefaultProviderRegistry({
			okxWebSocketFactory: (url) => {
				const socket = new FakeWebSocket(url);
				sockets.push(socket);
				return socket;
			}
		}).getProvider('okx')!.liveHub;
		const instrument = 'OKX:BTC/TRY';
		const updates: LiveOhlcUpdate[] = [];
		const subscriber = {
			onUpdate: (batch: LiveOhlcUpdate[]) => updates.push(...batch),
			onStatusChange: vi.fn()
		};
		const off = hub.subscribe(instrument, timeframe, subscriber);
		off();
		const stop = hub.subscribe(instrument, timeframe, subscriber);
		try {
			const arg = { channel, instId: 'BTC-TRY' };
			const socket = sockets[1];
			socket.open();
			expect(socket.sent).toEqual([{ op: 'subscribe', args: [arg] }]);
			const data = [[String(Date.parse(date)), '10', '12', '9', '11.123', '7.25', '78', '78', '0']];
			sockets[0].emit('message', { data: JSON.stringify({ arg, data }) });
			socket.emit('message', {
				data: JSON.stringify({ arg: { ...arg, instId: 'BTC-EUR' }, data })
			});
			socket.emit('message', { data: JSON.stringify({ arg, data }) });
			expect(updates).toEqual([
				{
					instrument,
					timeframe,
					volumeMode: 'total',
					openTime: Date.parse(date) / 1000,
					open: 10,
					high: 12,
					low: 9,
					close: 11.123,
					volume: 7.25,
					isClosed: false
				}
			]);
			expect(subscriber.onStatusChange).toHaveBeenLastCalledWith('live');
		} finally {
			stop();
		}
		expect(sockets.map((s) => s.readyState)).toEqual([3, 3]);
	}
);

it('marks a pong-only OKX connection stale and cancels pending reconnects on disposal', () => {
	vi.useFakeTimers();
	const sockets: FakeWebSocket[] = [];
	const hub = createDefaultProviderRegistry({
		okxWebSocketFactory: (url) => {
			const socket = new FakeWebSocket(url);
			socket.send = (data) => socket.sent.push(data);
			sockets.push(socket);
			return socket;
		}
	}).getProvider('okx')!.liveHub;
	const onStatusChange = vi.fn();
	const stop = hub.subscribe('OKX:BTC/TRY', '1H', { onUpdate: vi.fn(), onStatusChange });
	try {
		const socket = sockets[0];
		socket.open();
		for (let i = 0; i < 2; i++) {
			vi.advanceTimersByTime(20000);
			expect(socket.sent.at(-1)).toBe('ping');
			socket.emit('message', { data: 'pong' });
		}
		vi.advanceTimersByTime(5000);
		expect(onStatusChange).toHaveBeenLastCalledWith('stale');
		hub.dispose?.();
		vi.advanceTimersByTime(60000);
		expect(sockets).toHaveLength(1);
	} finally {
		stop();
		vi.useRealTimers();
	}
});
