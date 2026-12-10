import type { Pair } from '#lib/types/market.ts';
import { fetchKrakenJson, type FetchFn } from './client';

const KRAKEN_ASSET_PAIRS_ENDPOINT = 'https://api.kraken.com/0/public/AssetPairs';

interface KrakenAssetPairRaw {
	altname?: string;
	wsname?: string;
	base?: string;
	quote?: string;
	pair_decimals?: number;
	lot_decimals?: number;
	status?: string;
}

export interface FetchKrakenAssetPairsOptions {
	fetch?: FetchFn;
}

function normalizeAsset(asset: string): string {
	const upper = asset.trim().toUpperCase();
	if (upper === 'XBT') return 'BTC';
	return upper;
}

export async function fetchKrakenAssetPairs(
	options: FetchKrakenAssetPairsOptions = {}
): Promise<Pair[]> {
	const result = await fetchKrakenJson<Record<string, KrakenAssetPairRaw>>(
		KRAKEN_ASSET_PAIRS_ENDPOINT,
		'AssetPairs',
		options.fetch
	);

	const pairs: Pair[] = [];

	for (const [id, info] of Object.entries(result)) {
		if (!info || info.status !== 'online') continue;
		if (!info.wsname || !info.wsname.includes('/')) continue;

		const [rawBase, rawQuote] = info.wsname.split('/');
		if (!rawBase || !rawQuote) continue;

		const base = normalizeAsset(rawBase);
		const quote = normalizeAsset(rawQuote);
		const displayName = `${base}/${quote}`;

		pairs.push({
			id,
			displayName,
			base,
			quote,
			wsSymbol: displayName,
			priceDecimals: typeof info.pair_decimals === 'number' ? info.pair_decimals : 2,
			volumeDecimals: typeof info.lot_decimals === 'number' ? info.lot_decimals : 8
		});
	}

	return pairs;
}
