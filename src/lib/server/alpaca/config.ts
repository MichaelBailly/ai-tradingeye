export const ALPACA_DATA_FEEDS = ['delayed_sip', 'sip', 'iex'] as const;

export type AlpacaDataFeed = (typeof ALPACA_DATA_FEEDS)[number];

export const ALPACA_PAPER_TRADING_BASE_URL = 'https://paper-api.alpaca.markets';
export const ALPACA_LIVE_TRADING_BASE_URL = 'https://api.alpaca.markets';
export const ALPACA_DATA_BASE_URL = 'https://data.alpaca.markets';

export interface AlpacaConfigInput {
	apiKeyId?: string;
	apiSecretKey?: string;
	dataFeed?: string;
	paper?: string | boolean;
	/** Optional internal/test override for the Trading API base URL (`ALPACA_TRADING_BASE_URL`). */
	tradingBaseUrl?: string;
	/** Optional internal/test override for the Market Data API base URL (`ALPACA_DATA_BASE_URL`). */
	dataBaseUrl?: string;
}

export interface AlpacaConfig {
	apiKeyId: string;
	apiSecretKey: string;
	dataFeed: AlpacaDataFeed;
	paper: boolean;
	tradingBaseUrl: string;
	dataBaseUrl: string;
}

export function parseAlpacaDataFeed(raw: string | undefined): AlpacaDataFeed {
	const normalized = raw?.trim().toLowerCase();
	if (!normalized) return 'delayed_sip';
	if ((ALPACA_DATA_FEEDS as readonly string[]).includes(normalized)) {
		return normalized as AlpacaDataFeed;
	}
	throw new Error(`Invalid ALPACA_DATA_FEED "${raw}". Expected "delayed_sip", "sip", or "iex".`);
}

export function parseAlpacaPaper(raw: string | boolean | undefined): boolean {
	if (typeof raw === 'boolean') return raw;
	const normalized = raw?.trim().toLowerCase();
	if (!normalized || normalized === 'true') return true;
	if (normalized === 'false') return false;
	throw new Error(`Invalid ALPACA_PAPER "${raw}". Expected "true" or "false".`);
}

export function createAlpacaConfig(input: AlpacaConfigInput): AlpacaConfig | null {
	const apiKeyId = input.apiKeyId?.trim();
	const apiSecretKey = input.apiSecretKey?.trim();
	if (!apiKeyId || !apiSecretKey) {
		return null;
	}

	const dataFeed = parseAlpacaDataFeed(input.dataFeed);
	const paper = parseAlpacaPaper(input.paper);
	const tradingBaseUrl =
		input.tradingBaseUrl?.trim().replace(/\/+$/, '') ||
		(paper ? ALPACA_PAPER_TRADING_BASE_URL : ALPACA_LIVE_TRADING_BASE_URL);
	const dataBaseUrl = input.dataBaseUrl?.trim().replace(/\/+$/, '') || ALPACA_DATA_BASE_URL;

	return {
		apiKeyId,
		apiSecretKey,
		dataFeed,
		paper,
		tradingBaseUrl,
		dataBaseUrl
	};
}
