import { describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import { createKrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import {
	createDefaultProviderRegistry,
	createProviderRegistry,
	defaultProviderRegistry,
	getAlpacaConfigFromEnv
} from './registry';
import { createKrakenProvider } from './kraken';

vi.mock('$app/env/private', () => ({
	ALPACA_API_KEY_ID: 'PK_DOTENV_TEST',
	ALPACA_API_SECRET_KEY: 'SECRET_DOTENV_TEST',
	ALPACA_DATA_FEED: 'iex',
	ALPACA_PAPER: false,
	ALPACA_TRADING_BASE_URL: 'https://trading.example.test',
	ALPACA_DATA_BASE_URL: 'https://data.example.test'
}));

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
	it('enables US Stocks using SvelteKit private environment variables without shell exports', () => {
		vi.stubEnv('ALPACA_API_KEY_ID', undefined);
		vi.stubEnv('ALPACA_API_SECRET_KEY', undefined);
		try {
			expect(getAlpacaConfigFromEnv()).toEqual({
				apiKeyId: 'PK_DOTENV_TEST',
				apiSecretKey: 'SECRET_DOTENV_TEST',
				dataFeed: 'iex',
				paper: false,
				tradingBaseUrl: 'https://trading.example.test',
				dataBaseUrl: 'https://data.example.test'
			});
			expect(defaultProviderRegistry.resolveInstrument('NASDAQ:AAPL')?.provider).toBe('alpaca');
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it('keeps US Stocks disabled when either credential is missing', () => {
		expect(getAlpacaConfigFromEnv({})).toBeNull();
		expect(getAlpacaConfigFromEnv({ ALPACA_API_KEY_ID: 'PK_TEST' })).toBeNull();
		expect(getAlpacaConfigFromEnv({ ALPACA_API_SECRET_KEY: 'SECRET_TEST' })).toBeNull();
	});

	it('resolves KRAKEN:* instruments to the Kraken provider and returns undefined for unregistered exchanges', () => {
		const registry = createDefaultProviderRegistry();
		const kraken = registry.resolveInstrument('KRAKEN:BTC/USD');

		expect(kraken?.provider).toBe('kraken');
		expect(kraken?.synthesizesMonthlyFromDaily).toBe(true);
		expect(registry.resolveInstrument('NASDAQ:AAPL')).toBeUndefined();
		expect(registry.resolveInstrument('INVALID')).toBeUndefined();
		expect(registry.listProviders().map((p) => p.provider)).toEqual(['kraken']);
	});

	it('registers the Alpaca provider when alpacaConfig is provided and routes US stock exchanges to it', () => {
		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST'
		})!;
		const registry = createDefaultProviderRegistry({ alpacaConfig });

		expect(registry.listProviders().map((p) => p.provider)).toEqual(['kraken', 'alpaca']);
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
