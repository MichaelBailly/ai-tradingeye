import { describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import { createCandleService, type CandleService } from '#lib/server/candles/service.ts';
import { createDb } from '#lib/server/db/factory.ts';
import {
	createInstrumentService,
	type InstrumentService
} from '#lib/server/instruments/service.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
import type { Candle, Instrument } from '#lib/types/market.ts';
import { loadChartPage } from './pageLoad';

const SAMPLE_INSTRUMENTS: Instrument[] = [
	{
		id: 'KRAKEN:BTC/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'BTC/USD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wireSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'KRAKEN:ETH/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'ETH/USD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wireSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	}
];

const SAMPLE_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 42000,
		high: 43000,
		low: 41500,
		close: 42800,
		volume: 1200,
		isClosed: true
	}
];

describe('+page.server.ts loadChartPage', () => {
	it('falls back to KRAKEN:BTC/USD when URL instrument is not in the loaded catalog', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getInstruments = vi.fn<InstrumentService['getInstruments']>().mockResolvedValue({
			instruments: SAMPLE_INSTRUMENTS,
			stale: false,
			syncedAt: 1704067200
		});

		const result = await loadChartPage(
			new URL('http://localhost/?instrument=KRAKEN:FOO-BAR&tf=1D'),
			{
				candleService: { getCandles },
				instrumentService: { getInstruments }
			}
		);

		expect(getCandles).toHaveBeenCalledWith({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(result.instrument).toBe('KRAKEN:BTC/USD');
		expect(result.priceDecimals).toBe(1);
		expect(result.candles).toEqual(SAMPLE_CANDLES);
		expect(result.stale).toBe(false);
	});

	it('uses the requested instrument when it exists in the catalog', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '4H',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getInstruments = vi.fn<InstrumentService['getInstruments']>().mockResolvedValue({
			instruments: SAMPLE_INSTRUMENTS,
			stale: false,
			syncedAt: 1704067200
		});

		const result = await loadChartPage(
			new URL('http://localhost/?instrument=KRAKEN:ETH-USD&tf=4H'),
			{
				candleService: { getCandles },
				instrumentService: { getInstruments }
			}
		);

		expect(getCandles).toHaveBeenCalledWith({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		expect(result.instrument).toBe('KRAKEN:ETH/USD');
		expect(result.priceDecimals).toBe(2);
	});

	it('hydrates Drawings for the resolved Instrument on initial page load', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1D',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getInstruments = vi.fn<InstrumentService['getInstruments']>().mockResolvedValue({
			instruments: SAMPLE_INSTRUMENTS,
			stale: false,
			syncedAt: 1704067200
		});
		const sampleDrawings = [
			{
				id: 'rect-1',
				instrument: 'KRAKEN:ETH/USD',
				type: 'rectangle' as const,
				points: [
					{ time: 1704067200, price: 2200 },
					{ time: 1704153600, price: 2400 }
				] as [{ time: number; price: number }, { time: number; price: number }],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 1,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				},
				createdAt: 1704067200000,
				updatedAt: 1704067200000
			}
		];
		const listByInstrument = vi.fn().mockReturnValue(sampleDrawings);

		const result = await loadChartPage(
			new URL('http://localhost/?instrument=KRAKEN:ETH-USD&tf=1D'),
			{
				candleService: { getCandles },
				instrumentService: { getInstruments },
				drawingService: { listByInstrument }
			}
		);

		expect(listByInstrument).toHaveBeenCalledWith('KRAKEN:ETH/USD');
		expect(result.drawings).toEqual(sampleDrawings);
	});

	it('loads Alpaca US Stock candles and price/volume decimals via SSR with in-memory SQLite', async () => {
		const { db, client } = createDb(':memory:');
		try {
			const alpacaConfig = createAlpacaConfig({
				apiKeyId: 'PK_TEST',
				apiSecretKey: 'SECRET_TEST',
				dataFeed: 'delayed_sip'
			})!;
			const nowMs = Date.UTC(2024, 5, 10, 18, 0, 0);

			const mockFetch = vi.fn<typeof fetch>().mockImplementation((input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.includes('/0/public/AssetPairs')) {
					return Promise.resolve(
						new Response(JSON.stringify({ error: [], result: {} }), {
							status: 200,
							headers: { 'content-type': 'application/json' }
						})
					);
				}
				if (url.includes('/v2/assets')) {
					return Promise.resolve(
						new Response(
							JSON.stringify([
								{
									id: 'brk',
									class: 'us_equity',
									exchange: 'NYSE',
									symbol: 'BRK.B',
									name: 'Berkshire Hathaway Inc.',
									status: 'active',
									tradable: true
								}
							]),
							{ status: 200, headers: { 'content-type': 'application/json' } }
						)
					);
				}
				if (url.includes('/v2/stocks/bars')) {
					return Promise.resolve(
						new Response(
							JSON.stringify({
								bars: {
									'BRK.B': [
										{
											t: '2024-06-07T04:00:00Z',
											o: 408.5,
											h: 410.2,
											l: 407.1,
											c: 409.45,
											v: 3250000
										}
									]
								},
								next_page_token: null
							}),
							{ status: 200, headers: { 'content-type': 'application/json' } }
						)
					);
				}
				return Promise.reject(new Error(`Unexpected URL: ${url}`));
			});

			const registry = createDefaultProviderRegistry({
				fetch: mockFetch,
				alpacaConfig,
				now: () => nowMs
			});
			const instrumentService = createInstrumentService({ db, registry, now: () => nowMs });
			const candleService = createCandleService({ db, registry, now: () => nowMs });

			const result = await loadChartPage(new URL('http://localhost/?instrument=NYSE:BRK.B&tf=1D'), {
				candleService,
				instrumentService
			});

			expect(result.instrument).toBe('NYSE:BRK.B');
			expect(result.timeframe).toBe('1D');
			expect(result.priceDecimals).toBe(2);
			expect(result.volumeDecimals).toBe(0);
			expect(result.stale).toBe(false);
			expect(result.candles).toHaveLength(1);
			expect(result.candles[0]?.close).toBe(409.45);
		} finally {
			client.close();
		}
	});
});
