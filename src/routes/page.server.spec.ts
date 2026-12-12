import { describe, expect, it, vi } from 'vitest';
import type { CandleService } from '#lib/server/candles/service.ts';
import type { InstrumentService } from '#lib/server/instruments/service.ts';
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
});
