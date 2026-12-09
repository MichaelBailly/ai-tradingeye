import { describe, expect, it, vi } from 'vitest';
import type { CandleService } from '#lib/server/candles/service.ts';
import type { PairService } from '#lib/server/pairs/service.ts';
import type { Candle, Pair } from '#lib/types/market.ts';
import { loadChartPage } from './pageLoad';

const SAMPLE_PAIRS: Pair[] = [
	{
		id: 'XXBTZUSD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wsSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'XETHZUSD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wsSymbol: 'ETH/USD',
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
	it('falls back to BTC/USD when URL pair is not in the loaded Kraken catalog', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			pair: 'BTC/USD',
			timeframe: '1D',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getPairs = vi.fn<PairService['getPairs']>().mockResolvedValue({
			pairs: SAMPLE_PAIRS,
			stale: false,
			syncedAt: 1704067200
		});

		const result = await loadChartPage(new URL('http://localhost/?pair=FOO-BAR&tf=1D'), {
			candleService: { getCandles },
			pairService: { getPairs }
		});

		expect(getCandles).toHaveBeenCalledWith({ pair: 'BTC/USD', timeframe: '1D' });
		expect(result.pair).toBe('BTC/USD');
		expect(result.priceDecimals).toBe(1);
		expect(result.candles).toEqual(SAMPLE_CANDLES);
		expect(result.stale).toBe(false);
	});

	it('uses the requested pair when it exists in the Kraken catalog', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			pair: 'ETH/USD',
			timeframe: '4H',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getPairs = vi.fn<PairService['getPairs']>().mockResolvedValue({
			pairs: SAMPLE_PAIRS,
			stale: false,
			syncedAt: 1704067200
		});

		const result = await loadChartPage(new URL('http://localhost/?pair=ETH-USD&tf=4H'), {
			candleService: { getCandles },
			pairService: { getPairs }
		});

		expect(getCandles).toHaveBeenCalledWith({ pair: 'ETH/USD', timeframe: '4H' });
		expect(result.pair).toBe('ETH/USD');
		expect(result.priceDecimals).toBe(2);
	});

	it('hydrates Drawings for the resolved Pair on initial page load', async () => {
		const getCandles = vi.fn<CandleService['getCandles']>().mockResolvedValue({
			pair: 'ETH/USD',
			timeframe: '1D',
			candles: SAMPLE_CANDLES,
			stale: false
		});
		const getPairs = vi.fn<PairService['getPairs']>().mockResolvedValue({
			pairs: SAMPLE_PAIRS,
			stale: false,
			syncedAt: 1704067200
		});
		const sampleDrawings = [
			{
				id: 'rect-1',
				pair: 'ETH/USD',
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
		const listByPair = vi.fn().mockReturnValue(sampleDrawings);

		const result = await loadChartPage(new URL('http://localhost/?pair=ETH-USD&tf=1D'), {
			candleService: { getCandles },
			pairService: { getPairs },
			drawingService: { listByPair, create: vi.fn() }
		});

		expect(listByPair).toHaveBeenCalledWith('ETH/USD');
		expect(result.drawings).toEqual(sampleDrawings);
	});
});
