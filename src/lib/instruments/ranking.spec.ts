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
});
