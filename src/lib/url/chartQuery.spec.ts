import { describe, expect, it } from 'vitest';
import {
	isValidInstrumentId,
	normalizeInstrumentParam,
	parseInstrumentId
} from '#lib/types/market.ts';
import {
	buildChartQueryUrl,
	formatInstrumentForUrl,
	parseChartQuery,
	parseInstrumentFromUrl,
	parseTimeframeFromUrl
} from './chartQuery';

describe('Instrument ID normalization and validation', () => {
	it('normalizes and parses exchange-qualified crypto Pairs and US Stock Tickers', () => {
		expect(normalizeInstrumentParam('kraken:btc-usd')).toBe('KRAKEN:BTC/USD');
		expect(normalizeInstrumentParam(' KRAKEN:ETH/EUR ')).toBe('KRAKEN:ETH/EUR');
		expect(normalizeInstrumentParam('nasdaq:aapl')).toBe('NASDAQ:AAPL');
		expect(normalizeInstrumentParam('nyse:brk.b')).toBe('NYSE:BRK.B');
		expect(normalizeInstrumentParam('arca:spy')).toBe('ARCA:SPY');

		expect(parseInstrumentId('KRAKEN:BTC-USD')).toEqual({
			id: 'KRAKEN:BTC/USD',
			exchange: 'KRAKEN',
			symbol: 'BTC/USD'
		});
		expect(parseInstrumentId('NYSE:BRK.B')).toEqual({
			id: 'NYSE:BRK.B',
			exchange: 'NYSE',
			symbol: 'BRK.B'
		});
		expect(parseInstrumentId('NASDAQ:AAPL')).toEqual({
			id: 'NASDAQ:AAPL',
			exchange: 'NASDAQ',
			symbol: 'AAPL'
		});
	});

	it('rejects unprefixed or malformed instrument identifiers', () => {
		expect(isValidInstrumentId('KRAKEN:BTC/USD')).toBe(true);
		expect(isValidInstrumentId('NASDAQ:AAPL')).toBe(true);
		expect(isValidInstrumentId('NYSE:BRK.B')).toBe(true);

		expect(isValidInstrumentId('BTC/USD')).toBe(false);
		expect(isValidInstrumentId('KRAKEN:')).toBe(false);
		expect(isValidInstrumentId(':BTC/USD')).toBe(false);
		expect(isValidInstrumentId('KRAKEN:BTC/USD/EXTRA')).toBe(false);
		expect(isValidInstrumentId('KRAKEN:BTC/')).toBe(false);
		expect(isValidInstrumentId('NYSE:BRK..B')).toBe(false);
		expect(isValidInstrumentId('NYSE:.BRK')).toBe(false);
		expect(parseInstrumentId('BTC/USD')).toBeNull();
	});
});

describe('chartQuery URL helpers', () => {
	it('formats Instruments for URL query strings with hyphenated crypto slashes and preserved dots', () => {
		expect(formatInstrumentForUrl('KRAKEN:BTC/USD')).toBe('KRAKEN:BTC-USD');
		expect(formatInstrumentForUrl('kraken:eth/eur')).toBe('KRAKEN:ETH-EUR');
		expect(formatInstrumentForUrl('NASDAQ:AAPL')).toBe('NASDAQ:AAPL');
		expect(formatInstrumentForUrl('NYSE:BRK.B')).toBe('NYSE:BRK.B');
	});

	it('parses valid Instruments and falls back to KRAKEN:BTC/USD when omitted or invalid', () => {
		expect(parseInstrumentFromUrl(null)).toBe('KRAKEN:BTC/USD');
		expect(parseInstrumentFromUrl('')).toBe('KRAKEN:BTC/USD');
		expect(parseInstrumentFromUrl('KRAKEN:ETH-USD')).toBe('KRAKEN:ETH/USD');
		expect(parseInstrumentFromUrl('kraken:sol-usdt')).toBe('KRAKEN:SOL/USDT');
		expect(parseInstrumentFromUrl('KRAKEN:XRP/USD')).toBe('KRAKEN:XRP/USD');
		expect(parseInstrumentFromUrl('NASDAQ:AAPL')).toBe('NASDAQ:AAPL');
		expect(parseInstrumentFromUrl('NYSE:BRK.B')).toBe('NYSE:BRK.B');
		expect(parseInstrumentFromUrl('BTC-USD')).toBe('KRAKEN:BTC/USD');
		expect(parseInstrumentFromUrl('NOTANINSTRUMENT')).toBe('KRAKEN:BTC/USD');
		expect(parseInstrumentFromUrl('KRAKEN:BTC-USD-EXTRA')).toBe('KRAKEN:BTC/USD');
		expect(parseInstrumentFromUrl('KRAKEN:BTC/')).toBe('KRAKEN:BTC/USD');
	});

	it('parses valid Timeframes case-insensitively and falls back to 1D when omitted or invalid', () => {
		expect(parseTimeframeFromUrl(null)).toBe('1D');
		expect(parseTimeframeFromUrl('')).toBe('1D');
		expect(parseTimeframeFromUrl('1h')).toBe('1H');
		expect(parseTimeframeFromUrl('4H')).toBe('4H');
		expect(parseTimeframeFromUrl('1w')).toBe('1W');
		expect(parseTimeframeFromUrl('1M')).toBe('1M');
		expect(parseTimeframeFromUrl('5m')).toBe('1D');
		expect(parseTimeframeFromUrl('invalid')).toBe('1D');
	});

	it('parses instrument and tf together from URLSearchParams and ignores legacy pair param', () => {
		expect(parseChartQuery(new URLSearchParams(''))).toEqual({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D'
		});
		expect(parseChartQuery(new URLSearchParams('instrument=KRAKEN:ETH-USD&tf=1W'))).toEqual({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1W'
		});
		expect(parseChartQuery(new URLSearchParams('instrument=NYSE:BRK.B&tf=4H'))).toEqual({
			instrument: 'NYSE:BRK.B',
			timeframe: '4H'
		});
		expect(parseChartQuery(new URLSearchParams('pair=ETH-USD&tf=1W'))).toEqual({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1W'
		});
		expect(parseChartQuery(new URLSearchParams('instrument=bad&tf=bad'))).toEqual({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D'
		});
	});

	it('builds canonical relative URL with instrument and tf, stripping legacy pair param', () => {
		const url = buildChartQueryUrl(
			new URL('http://localhost/?foo=bar&pair=BTC-USD&instrument=KRAKEN:BTC/USD&tf=1D'),
			{
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H'
			}
		);
		expect(url).toBe('/?foo=bar&instrument=KRAKEN:ETH-USD&tf=4H');

		const fresh = buildChartQueryUrl(new URL('http://localhost/'), {
			instrument: 'NYSE:BRK.B',
			timeframe: '1M'
		});
		expect(fresh).toBe('/?instrument=NYSE:BRK.B&tf=1M');
	});
});
