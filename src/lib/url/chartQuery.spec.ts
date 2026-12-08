import { describe, expect, it } from 'vitest';
import {
	buildChartQueryUrl,
	formatPairForUrl,
	parseChartQuery,
	parsePairFromUrl,
	parseTimeframeFromUrl
} from './chartQuery';

describe('chartQuery URL helpers', () => {
	it('formats Pairs with hyphen separators for URL query strings', () => {
		expect(formatPairForUrl('BTC/USD')).toBe('BTC-USD');
		expect(formatPairForUrl('eth/eur')).toBe('ETH-EUR');
	});

	it('parses valid hyphenated or slash Pairs and falls back to BTC/USD when omitted or invalid', () => {
		expect(parsePairFromUrl(null)).toBe('BTC/USD');
		expect(parsePairFromUrl('')).toBe('BTC/USD');
		expect(parsePairFromUrl('ETH-USD')).toBe('ETH/USD');
		expect(parsePairFromUrl('sol-usdt')).toBe('SOL/USDT');
		expect(parsePairFromUrl('XRP/USD')).toBe('XRP/USD');
		expect(parsePairFromUrl('NOTAPAIR')).toBe('BTC/USD');
		expect(parsePairFromUrl('BTC-USD-EXTRA')).toBe('BTC/USD');
		expect(parsePairFromUrl('BTC/')).toBe('BTC/USD');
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

	it('parses pair and tf together from URLSearchParams', () => {
		expect(parseChartQuery(new URLSearchParams(''))).toEqual({
			pair: 'BTC/USD',
			timeframe: '1D'
		});
		expect(parseChartQuery(new URLSearchParams('pair=ETH-USD&tf=1W'))).toEqual({
			pair: 'ETH/USD',
			timeframe: '1W'
		});
		expect(parseChartQuery(new URLSearchParams('pair=bad&tf=bad'))).toEqual({
			pair: 'BTC/USD',
			timeframe: '1D'
		});
	});

	it('builds canonical relative URL with hyphenated pair and tf while preserving other params', () => {
		const url = buildChartQueryUrl(new URL('http://localhost/?foo=bar&pair=BTC/USD&tf=1D'), {
			pair: 'ETH/USD',
			timeframe: '4H'
		});
		expect(url).toBe('/?foo=bar&pair=ETH-USD&tf=4H');

		const fresh = buildChartQueryUrl(new URL('http://localhost/'), {
			pair: 'BTC/USD',
			timeframe: '1M'
		});
		expect(fresh).toBe('/?pair=BTC-USD&tf=1M');
	});
});
