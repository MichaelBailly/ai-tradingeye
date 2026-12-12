import { describe, expect, it, vi } from 'vitest';
import { createKrakenLiveHub } from '#lib/server/kraken/liveHub.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import { createDefaultProviderRegistry, createProviderRegistry } from './registry';
import { createKrakenProvider } from './kraken';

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
		expect(registry.listProviders().map((p) => p.provider)).toEqual(['kraken']);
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
