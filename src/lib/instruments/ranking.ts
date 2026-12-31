import type { AssetClass, Instrument } from '#lib/types/market.ts';

export type CryptoExchangeFilter = 'all' | 'KRAKEN' | 'OKX';
export type MarketFilter = 'all' | AssetClass;

const POPULAR_BASES = [
	'BTC',
	'ETH',
	'SOL',
	'XRP',
	'ADA',
	'DOGE',
	'AVAX',
	'DOT',
	'LINK',
	'LTC',
	'UNI',
	'ATOM',
	'XLM',
	'BCH',
	'SUI',
	'NEAR',
	'APT',
	'ARB',
	'OP',
	'PEPE',
	'SHIB',
	'USDT',
	'USDC'
] as const;

const POPULAR_BASE_RANK = new Map<string, number>(
	POPULAR_BASES.map((base, index) => [base, index])
);

const POPULAR_US_STOCKS = [
	'SPY',
	'QQQ',
	'AAPL',
	'MSFT',
	'NVDA',
	'AMZN',
	'GOOGL',
	'GOOG',
	'META',
	'TSLA',
	'BRK.B',
	'AVGO',
	'JPM',
	'V',
	'LLY',
	'IWM',
	'DIA',
	'AMD',
	'NFLX',
	'COST',
	'DIS',
	'INTC',
	'GLD',
	'TLT'
] as const;

const POPULAR_US_STOCK_RANK = new Map<string, number>(
	POPULAR_US_STOCKS.map((ticker, index) => [ticker, index])
);

function getPopularityScore(instrument: Instrument): number {
	if (instrument.assetClass === 'us_equity') {
		const stockRank = POPULAR_US_STOCK_RANK.get(instrument.symbol.toUpperCase());
		if (stockRank !== undefined) {
			return 50 + stockRank;
		}
		return 550;
	}

	const base = instrument.base;
	const quote = instrument.quote;

	if (base && quote) {
		const baseRank = POPULAR_BASE_RANK.get(base);
		const isPopularBase = baseRank !== undefined;

		if (isPopularBase && quote === 'USD') {
			return baseRank;
		}
		if (isPopularBase && quote === 'EUR') {
			return 100 + baseRank;
		}
		if (isPopularBase && (quote === 'USDT' || quote === 'USDC')) {
			return 150 + baseRank;
		}
		if (quote === 'USD') {
			return 200;
		}
		if (quote === 'EUR') {
			return 300;
		}
		if (quote === 'USDT' || quote === 'USDC') {
			return 400;
		}
		return 500;
	}

	return 600;
}

export function compareInstrumentsByPopularity(a: Instrument, b: Instrument): number {
	const scoreDiff = getPopularityScore(a) - getPopularityScore(b);
	if (scoreDiff !== 0) return scoreDiff;
	return a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id);
}

export function rankInstruments(instruments: readonly Instrument[]): Instrument[] {
	return [...instruments].sort(compareInstrumentsByPopularity);
}

function normalizeQuery(raw: string): {
	upper: string;
	normalized: string;
	compact: string;
} {
	const upper = raw
		.trim()
		.toUpperCase()
		.replace(/\bXBT\b/g, 'BTC');
	const slashNormalized = upper.replace(/[-\s]+/g, '/');
	const compact = slashNormalized.replace(/[:/]/g, '');
	return { upper, normalized: slashNormalized, compact };
}

function getSearchMatchTier(
	instrument: Instrument,
	upper: string,
	normalized: string,
	compact: string
): number | null {
	const id = instrument.id.toUpperCase();
	const symbol = instrument.symbol.toUpperCase();
	const display = instrument.displayName.toUpperCase();
	const compactSymbol =
		instrument.base && instrument.quote
			? `${instrument.base}${instrument.quote}`.toUpperCase()
			: symbol.replace(/\./g, '');
	const base = instrument.base?.toUpperCase() ?? '';
	const quote = instrument.quote?.toUpperCase() ?? '';

	if (id === upper || id === normalized || symbol === normalized || compactSymbol === compact) {
		return 0;
	}
	if (
		(base && (base === compact || base.startsWith(compact))) ||
		symbol === upper ||
		symbol.startsWith(upper)
	) {
		return 1;
	}
	if (
		symbol.startsWith(normalized) ||
		compactSymbol.startsWith(compact) ||
		display.startsWith(upper)
	) {
		return 2;
	}
	if (quote && (quote === compact || quote.startsWith(compact))) {
		return 3;
	}
	if (
		symbol.includes(normalized) ||
		compactSymbol.includes(compact) ||
		display.includes(upper) ||
		id.includes(upper) ||
		id.includes(normalized)
	) {
		return 4;
	}
	return null;
}

export function filterAndRankInstruments(
	instruments: readonly Instrument[],
	query: string,
	marketFilter: MarketFilter = 'all',
	exchangeFilter: CryptoExchangeFilter = 'all'
): Instrument[] {
	const scoped =
		marketFilter === 'all'
			? instruments
			: instruments.filter(
					(instrument) =>
						instrument.assetClass === marketFilter &&
						(marketFilter !== 'crypto' ||
							exchangeFilter === 'all' ||
							instrument.exchange === exchangeFilter)
				);

	const trimmed = query.trim();
	if (!trimmed) {
		return rankInstruments(scoped);
	}

	const { upper, normalized, compact } = normalizeQuery(trimmed);
	const qualifier = upper.includes(':') ? upper.slice(0, upper.indexOf(':')) : null;
	const scored: Array<{ instrument: Instrument; tier: number }> = [];

	for (const instrument of scoped) {
		if (qualifier !== null && instrument.exchange !== qualifier) continue;
		const tier = getSearchMatchTier(instrument, upper, normalized, compact);
		if (tier !== null) {
			scored.push({ instrument, tier });
		}
	}

	scored.sort((a, b) => {
		if (a.tier !== b.tier) return a.tier - b.tier;
		return compareInstrumentsByPopularity(a.instrument, b.instrument);
	});

	return scored.map((entry) => entry.instrument);
}
