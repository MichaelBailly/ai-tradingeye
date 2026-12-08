import type { Pair } from '#lib/types/market.ts';
import { KrakenApiError, type FetchFn } from './client';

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

interface KrakenAssetPairsPayload {
	error?: string[];
	result?: Record<string, KrakenAssetPairRaw>;
}

export interface FetchKrakenAssetPairsOptions {
	fetch?: FetchFn;
}

function normalizeAssetSymbol(symbol: string): string {
	const upper = symbol.trim().toUpperCase();
	if (upper === 'XBT') return 'BTC';
	return upper;
}

export async function fetchKrakenAssetPairs(
	options: FetchKrakenAssetPairsOptions = {}
): Promise<Pair[]> {
	const fetchImpl = options.fetch ?? globalThis.fetch;

	const response = await fetchImpl(KRAKEN_ASSET_PAIRS_ENDPOINT, {
		headers: { accept: 'application/json' }
	});

	if (!response.ok) {
		throw new KrakenApiError(`Kraken AssetPairs request failed with HTTP ${response.status}`, {
			status: response.status
		});
	}

	const payload = (await response.json()) as KrakenAssetPairsPayload;

	if (Array.isArray(payload.error) && payload.error.length > 0) {
		throw new KrakenApiError(`Kraken AssetPairs API error: ${payload.error.join(', ')}`, {
			krakenErrors: payload.error
		});
	}

	if (!payload.result || typeof payload.result !== 'object') {
		throw new KrakenApiError('Kraken AssetPairs response missing result payload');
	}

	const pairs: Pair[] = [];

	for (const [id, info] of Object.entries(payload.result)) {
		if (!info || info.status !== 'online') continue;
		if (!info.wsname || !info.wsname.includes('/')) continue;

		const [rawBase, rawQuote] = info.wsname.split('/');
		if (!rawBase || !rawQuote) continue;

		const base = normalizeAssetSymbol(rawBase);
		const quote = normalizeAssetSymbol(rawQuote);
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
