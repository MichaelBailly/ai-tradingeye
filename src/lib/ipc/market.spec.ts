import { describe, expect, it, vi } from 'vitest';
import { createIpcMarketData, listInstrumentsIpc, loadCandlesIpc } from './market.ts';
import { DesktopIpcError } from './startup.ts';

describe('Desktop Market Data IPC adapter', () => {
	it('invokes list_instruments with optional trimmed query and validates response', async () => {
		const response = {
			instruments: [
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
				}
			],
			stale: false,
			syncedAt: 1700000000000,
			providers: {
				kraken: { available: true },
				alpaca: { available: false, reason: 'Configure Alpaca to enable US Stocks' }
			}
		};
		const invoke = vi.fn().mockResolvedValue(response);

		const result = await listInstrumentsIpc('  btc  ', invoke);
		expect(invoke).toHaveBeenCalledWith('list_instruments', { query: 'btc' });
		expect(result).toEqual(response);

		await listInstrumentsIpc(undefined, invoke);
		expect(invoke).toHaveBeenLastCalledWith('list_instruments', {});
	});

	it('invokes load_candles with explicit instrument and timeframe and preserves stale fallback', async () => {
		const staleResponse = {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles: [
				{
					openTime: 1704067200,
					open: 42000,
					high: 43000,
					low: 41000,
					close: 42500,
					volume: 120.5,
					isClosed: true
				}
			],
			stale: true,
			error: 'Kraken OHLC request failed with HTTP 429'
		};
		const invoke = vi.fn().mockResolvedValue(staleResponse);
		const transport = createIpcMarketData(invoke);

		const result = await transport.loadCandles(
			{ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' },
			new AbortController().signal
		);

		expect(invoke).toHaveBeenCalledWith('load_candles', {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D'
		});
		expect(result).toEqual(staleResponse);
	});

	it('preserves canonical IpcError codes on command rejection', async () => {
		const invoke = vi.fn().mockRejectedValue({
			code: 'provider_failure',
			message: 'Kraken OHLC request failed'
		});

		await expect(
			loadCandlesIpc({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' }, invoke)
		).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'provider_failure',
			message: 'Kraken OHLC request failed'
		});
	});

	it('normalizes unexpected bridge or payload errors into internal DesktopIpcError', async () => {
		const badPayloadInvoke = vi.fn().mockResolvedValue({ unexpected: true });
		await expect(
			loadCandlesIpc({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' }, badPayloadInvoke)
		).rejects.toBeInstanceOf(DesktopIpcError);

		const bridgeErrorInvoke = vi.fn().mockRejectedValue(new Error('IPC bridge closed'));
		await expect(listInstrumentsIpc(undefined, bridgeErrorInvoke)).rejects.toMatchObject({
			code: 'internal',
			message: 'IPC bridge closed'
		});
	});
});
