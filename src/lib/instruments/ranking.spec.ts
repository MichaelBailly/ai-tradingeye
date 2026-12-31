import { describe, expect, it } from 'vitest';
import type { Instrument } from '#lib/types/market.ts';
import { filterAndRankInstruments, rankInstruments } from './ranking';

function makeKrakenInstrument(base: string, quote: string, priceDecimals = 2): Instrument {
	const symbol = `${base}/${quote}`;
	return {
		id: `KRAKEN:${symbol}`,
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol,
		displayName: symbol,
		base,
		quote,
		wireSymbol: symbol,
		priceDecimals,
		volumeDecimals: 8
	};
}

function makeOkxInstrument(base: string, quote: string): Instrument {
	return {
		...makeKrakenInstrument(base, quote),
		id: `OKX:${base}/${quote}`,
		provider: 'okx',
		exchange: 'OKX',
		wireSymbol: `${base}-${quote}`
	};
}

function makeStockInstrument(exchange: string, symbol: string, displayName: string): Instrument {
	return {
		id: `${exchange}:${symbol}`,
		provider: 'alpaca',
		assetClass: 'us_equity',
		exchange,
		symbol,
		displayName,
		base: null,
		quote: null,
		wireSymbol: symbol,
		priceDecimals: 2,
		volumeDecimals: 0
	};
}

const SAMPLE_STOCKS: Instrument[] = [
	makeStockInstrument('NYSE', 'ZZZ', 'Zebra Corp'),
	makeStockInstrument('NASDAQ', 'NVDA', 'NVIDIA Corporation'),
	makeStockInstrument('NASDAQ', 'AAPL', 'Apple Inc.'),
	makeStockInstrument('ARCA', 'SPY', 'SPDR S&P 500 ETF Trust'),
	makeStockInstrument('NASDAQ', 'QQQ', 'Invesco QQQ Trust'),
	makeStockInstrument('NASDAQ', 'MSFT', 'Microsoft Corporation'),
	makeStockInstrument('NYSE', 'BRK.B', 'Berkshire Hathaway Inc. Class B'),
	makeStockInstrument('NYSE', 'IBM', 'International Business Machines')
];

const SAMPLE_INSTRUMENTS: Instrument[] = [
	makeKrakenInstrument('AAVE', 'JPY'),
	makeKrakenInstrument('ETH', 'EUR'),
	makeKrakenInstrument('SOL', 'USD'),
	makeKrakenInstrument('STETH', 'USD'),
	makeKrakenInstrument('BTC', 'EUR', 1),
	makeKrakenInstrument('BTC', 'USD', 1),
	makeKrakenInstrument('ETH', 'USD'),
	makeKrakenInstrument('ETH', 'GBP')
];

describe('Instrument ranking and search', () => {
	it('promotes popular stablecoin pairs ahead of less popular USD pairs beyond the picker limit', () => {
		const catalog = [
			...Array.from({ length: 160 }, (_, index) => makeKrakenInstrument(`ALT${index}`, 'USD')),
			makeOkxInstrument('BTC', 'USDT'),
			makeOkxInstrument('ETH', 'USDC'),
			makeKrakenInstrument('BTC', 'USDT')
		];
		expect(
			filterAndRankInstruments(catalog, '', 'crypto')
				.slice(0, 3)
				.map((i) => i.id)
		).toEqual(['KRAKEN:BTC/USDT', 'OKX:BTC/USDT', 'OKX:ETH/USDC']);
	});

	it('scopes duplicate pairs to the selected crypto exchange before limiting results', () => {
		const kraken = makeKrakenInstrument('BTC', 'USDT');
		const okx = makeOkxInstrument('BTC', 'USDT');
		const rare = makeOkxInstrument('ALT', 'JPY');
		const catalog = [
			...Array.from({ length: 160 }, (_, index) => makeKrakenInstrument(`ALT${index}`, 'USD')),
			kraken,
			okx,
			rare,
			...SAMPLE_STOCKS
		];
		expect(filterAndRankInstruments(catalog, '', 'crypto', 'OKX')).toEqual([okx, rare]);
		for (const query of ['BTCUSDT', 'BTC-USDT', 'BTC/USDT']) {
			expect(filterAndRankInstruments(catalog, query, 'crypto')).toEqual([kraken, okx]);
			expect(filterAndRankInstruments(catalog, query, 'crypto', 'KRAKEN')).toEqual([kraken]);
		}
		expect(filterAndRankInstruments(catalog, 'OKX:BTC/USDT', 'crypto', 'KRAKEN')).toEqual([]);
		expect(filterAndRankInstruments(catalog, 'OKX:BTC/USDT', 'all', 'KRAKEN')).toEqual([okx]);
		expect(filterAndRankInstruments(catalog, 'AAPL', 'us_equity', 'OKX').map((i) => i.id)).toEqual([
			'NASDAQ:AAPL'
		]);
	});

	it('treats a qualified exchange as a restriction even when another pair matches the compact text', () => {
		const okx = makeOkxInstrument('BTC', 'USDT');
		const catalog = [okx, makeKrakenInstrument('OKXBTC', 'USDT')];
		expect(filterAndRankInstruments(catalog, 'OKX:BTC/USDT')).toEqual([okx]);
	});

	it('ranks popular USD pairs first, followed by popular EUR pairs, then other USD/EUR and remaining pairs', () => {
		const ranked = rankInstruments(SAMPLE_INSTRUMENTS);
		expect(ranked.map((i) => i.id)).toEqual([
			'KRAKEN:BTC/USD',
			'KRAKEN:ETH/USD',
			'KRAKEN:SOL/USD',
			'KRAKEN:BTC/EUR',
			'KRAKEN:ETH/EUR',
			'KRAKEN:STETH/USD',
			'KRAKEN:AAVE/JPY',
			'KRAKEN:ETH/GBP'
		]);
	});

	it('filters across instruments and prioritizes base prefix & popular USD/EUR matches over substring matches', () => {
		const ethResults = filterAndRankInstruments(SAMPLE_INSTRUMENTS, 'eth');
		expect(ethResults.map((i) => i.id)).toEqual([
			'KRAKEN:ETH/USD',
			'KRAKEN:ETH/EUR',
			'KRAKEN:ETH/GBP',
			'KRAKEN:STETH/USD'
		]);
	});

	it('supports slash, dash, compact, exchange-qualified, and legacy XBT queries', () => {
		expect(filterAndRankInstruments(SAMPLE_INSTRUMENTS, 'xbt').map((i) => i.id)).toEqual([
			'KRAKEN:BTC/USD',
			'KRAKEN:BTC/EUR'
		]);
		expect(filterAndRankInstruments(SAMPLE_INSTRUMENTS, 'eth-eur').map((i) => i.id)).toEqual([
			'KRAKEN:ETH/EUR'
		]);
		expect(filterAndRankInstruments(SAMPLE_INSTRUMENTS, 'solusd').map((i) => i.id)).toEqual([
			'KRAKEN:SOL/USD'
		]);
		expect(filterAndRankInstruments(SAMPLE_INSTRUMENTS, 'KRAKEN:BTC/USD').map((i) => i.id)).toEqual(
			['KRAKEN:BTC/USD']
		);
	});

	it('ranks popular US Stocks and ETFs first when browsing with an empty query', () => {
		const ranked = rankInstruments(SAMPLE_STOCKS);
		expect(ranked.map((i) => i.id)).toEqual([
			'ARCA:SPY',
			'NASDAQ:QQQ',
			'NASDAQ:AAPL',
			'NASDAQ:MSFT',
			'NASDAQ:NVDA',
			'NYSE:BRK.B',
			'NYSE:IBM',
			'NYSE:ZZZ'
		]);
	});

	it('matches US Stocks by Ticker, dotted Ticker, Exchange-qualified ID, and company name', () => {
		const combined = [...SAMPLE_INSTRUMENTS, ...SAMPLE_STOCKS];

		expect(filterAndRankInstruments(combined, 'Apple').map((i) => i.id)).toEqual(['NASDAQ:AAPL']);
		expect(filterAndRankInstruments(combined, 'Berkshire Hathaway').map((i) => i.id)).toEqual([
			'NYSE:BRK.B'
		]);
		expect(filterAndRankInstruments(combined, 'BRK.B').map((i) => i.id)).toEqual(['NYSE:BRK.B']);
		expect(filterAndRankInstruments(combined, 'BRKB').map((i) => i.id)).toEqual(['NYSE:BRK.B']);
		expect(filterAndRankInstruments(combined, 'NASDAQ:NVDA').map((i) => i.id)).toEqual([
			'NASDAQ:NVDA'
		]);
	});

	it('filters by market tab (all, crypto, us_equity)', () => {
		const combined = [...SAMPLE_INSTRUMENTS, ...SAMPLE_STOCKS];

		const cryptoOnly = filterAndRankInstruments(combined, '', 'crypto');
		expect(cryptoOnly.every((i) => i.assetClass === 'crypto')).toBe(true);
		expect(cryptoOnly).toHaveLength(SAMPLE_INSTRUMENTS.length);

		const stocksOnly = filterAndRankInstruments(combined, '', 'us_equity');
		expect(stocksOnly.every((i) => i.assetClass === 'us_equity')).toBe(true);
		expect(stocksOnly[0]?.id).toBe('ARCA:SPY');

		const allMarkets = filterAndRankInstruments(combined, '', 'all');
		expect(allMarkets).toHaveLength(combined.length);
	});
});
