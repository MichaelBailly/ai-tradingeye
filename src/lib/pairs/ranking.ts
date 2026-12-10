import type { Pair } from '#lib/types/market.ts';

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

function getPopularityScore(pair: Pair): number {
	const baseRank = POPULAR_BASE_RANK.get(pair.base);
	const isPopularBase = baseRank !== undefined;

	if (isPopularBase && pair.quote === 'USD') {
		return baseRank;
	}
	if (isPopularBase && pair.quote === 'EUR') {
		return 100 + baseRank;
	}
	if (pair.quote === 'USD') {
		return 200;
	}
	if (pair.quote === 'EUR') {
		return 300;
	}
	if (pair.quote === 'USDT' || pair.quote === 'USDC') {
		return 400;
	}
	return 500;
}

export function comparePairsByPopularity(a: Pair, b: Pair): number {
	const scoreDiff = getPopularityScore(a) - getPopularityScore(b);
	if (scoreDiff !== 0) return scoreDiff;
	return a.displayName.localeCompare(b.displayName);
}

export function rankPairs(pairs: readonly Pair[]): Pair[] {
	return [...pairs].sort(comparePairsByPopularity);
}

function normalizeQuery(raw: string): { normalized: string; compact: string } {
	const upper = raw
		.trim()
		.toUpperCase()
		.replace(/\bXBT\b/g, 'BTC');
	const slashNormalized = upper.replace(/[-\s]+/g, '/');
	const compact = slashNormalized.replace(/\//g, '');
	return { normalized: slashNormalized, compact };
}

function getSearchMatchTier(pair: Pair, normalized: string, compact: string): number | null {
	const display = pair.displayName.toUpperCase();
	const compactDisplay = `${pair.base}${pair.quote}`.toUpperCase();
	const base = pair.base.toUpperCase();
	const quote = pair.quote.toUpperCase();
	const id = pair.id.toUpperCase();

	if (display === normalized || compactDisplay === compact) {
		return 0;
	}
	if (base === compact || base.startsWith(compact)) {
		return 1;
	}
	if (display.startsWith(normalized) || compactDisplay.startsWith(compact)) {
		return 2;
	}
	if (quote === compact || quote.startsWith(compact)) {
		return 3;
	}
	if (display.includes(normalized) || compactDisplay.includes(compact) || id.includes(compact)) {
		return 4;
	}
	return null;
}

export function filterAndRankPairs(pairs: readonly Pair[], query: string): Pair[] {
	const trimmed = query.trim();
	if (!trimmed) {
		return rankPairs(pairs);
	}

	const { normalized, compact } = normalizeQuery(trimmed);
	const scored: Array<{ pair: Pair; tier: number }> = [];

	for (const pair of pairs) {
		const tier = getSearchMatchTier(pair, normalized, compact);
		if (tier !== null) {
			scored.push({ pair, tier });
		}
	}

	scored.sort((a, b) => {
		if (a.tier !== b.tier) return a.tier - b.tier;
		return comparePairsByPopularity(a.pair, b.pair);
	});

	return scored.map((entry) => entry.pair);
}
