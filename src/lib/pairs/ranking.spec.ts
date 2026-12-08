import { describe, expect, it } from 'vitest';
import type { Pair } from '#lib/types/market.ts';
import { filterAndRankPairs, rankPairs } from './ranking';

const SAMPLE_PAIRS: Pair[] = [
	{
		id: 'AAVEJPY',
		displayName: 'AAVE/JPY',
		base: 'AAVE',
		quote: 'JPY',
		wsSymbol: 'AAVE/JPY',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'XETHZEUR',
		displayName: 'ETH/EUR',
		base: 'ETH',
		quote: 'EUR',
		wsSymbol: 'ETH/EUR',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'SOLUSD',
		displayName: 'SOL/USD',
		base: 'SOL',
		quote: 'USD',
		wsSymbol: 'SOL/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'STETHUSD',
		displayName: 'STETH/USD',
		base: 'STETH',
		quote: 'USD',
		wsSymbol: 'STETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'XXBTZEUR',
		displayName: 'BTC/EUR',
		base: 'BTC',
		quote: 'EUR',
		wsSymbol: 'BTC/EUR',
		priceDecimals: 1,
		volumeDecimals: 8
	},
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
	},
	{
		id: 'XETHZGBP',
		displayName: 'ETH/GBP',
		base: 'ETH',
		quote: 'GBP',
		wsSymbol: 'ETH/GBP',
		priceDecimals: 2,
		volumeDecimals: 8
	}
];

describe('Pair ranking and search', () => {
	it('ranks popular USD pairs first, followed by popular EUR pairs, then other USD/EUR and remaining pairs', () => {
		const ranked = rankPairs(SAMPLE_PAIRS);
		expect(ranked.map((p) => p.displayName)).toEqual([
			'BTC/USD',
			'ETH/USD',
			'SOL/USD',
			'BTC/EUR',
			'ETH/EUR',
			'STETH/USD',
			'AAVE/JPY',
			'ETH/GBP'
		]);
	});

	it('filters across pairs and prioritizes base prefix & popular USD/EUR matches over substring matches', () => {
		const ethResults = filterAndRankPairs(SAMPLE_PAIRS, 'eth');
		expect(ethResults.map((p) => p.displayName)).toEqual([
			'ETH/USD',
			'ETH/EUR',
			'ETH/GBP',
			'STETH/USD'
		]);
	});

	it('supports slash, dash, compact, and legacy XBT queries', () => {
		expect(filterAndRankPairs(SAMPLE_PAIRS, 'xbt').map((p) => p.displayName)).toEqual([
			'BTC/USD',
			'BTC/EUR'
		]);
		expect(filterAndRankPairs(SAMPLE_PAIRS, 'eth-eur').map((p) => p.displayName)).toEqual([
			'ETH/EUR'
		]);
		expect(filterAndRankPairs(SAMPLE_PAIRS, 'solusd').map((p) => p.displayName)).toEqual([
			'SOL/USD'
		]);
	});
});
