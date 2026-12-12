import type { FetchFn } from '#lib/server/providers/transport.ts';
import { parseInstrumentId, type Instrument } from '#lib/types/market.ts';
import { AlpacaApiError, fetchAlpacaJson } from './client';
import type { AlpacaConfig } from './config';

export const ALPACA_US_EQUITY_EXCHANGES = [
	'NASDAQ',
	'NYSE',
	'ARCA',
	'BATS',
	'AMEX',
	'NYSEARCA',
	'IEX',
	'OTC'
] as const;

const ALPACA_EXCHANGE_SET = new Set<string>(ALPACA_US_EQUITY_EXCHANGES);

export function isSupportedAlpacaExchange(exchange: string): boolean {
	return ALPACA_EXCHANGE_SET.has(exchange);
}

export interface AlpacaAssetRaw {
	id?: string;
	class?: string;
	exchange?: string;
	symbol?: string;
	name?: string;
	status?: string;
	tradable?: boolean;
}

export interface FetchAlpacaAssetsOptions {
	config: AlpacaConfig;
	fetch?: FetchFn;
}

export async function fetchAlpacaAssets(options: FetchAlpacaAssetsOptions): Promise<Instrument[]> {
	const url = new URL('/v2/assets', options.config.tradingBaseUrl);
	url.searchParams.set('status', 'active');
	url.searchParams.set('asset_class', 'us_equity');

	const payload = await fetchAlpacaJson<AlpacaAssetRaw[]>(
		url.toString(),
		options.config,
		'assets',
		options.fetch
	);

	if (!Array.isArray(payload)) {
		throw new AlpacaApiError('Alpaca assets response was not an array');
	}

	const instruments: Instrument[] = [];
	const seen = new Set<string>();

	for (const raw of payload) {
		if (!raw || raw.status !== 'active' || raw.tradable !== true) continue;
		if (raw.class && raw.class !== 'us_equity') continue;
		if (!raw.exchange || !raw.symbol) continue;

		const parsed = parseInstrumentId(`${raw.exchange}:${raw.symbol}`);
		if (!parsed || parsed.symbol.includes('/')) continue;
		if (!isSupportedAlpacaExchange(parsed.exchange)) continue;
		if (seen.has(parsed.id)) continue;
		seen.add(parsed.id);

		const displayName = raw.name?.trim() || parsed.symbol;

		instruments.push({
			id: parsed.id,
			provider: 'alpaca',
			assetClass: 'us_equity',
			exchange: parsed.exchange,
			symbol: parsed.symbol,
			displayName,
			base: null,
			quote: null,
			wireSymbol: parsed.symbol,
			priceDecimals: 2,
			volumeDecimals: 0
		});
	}

	return instruments;
}
