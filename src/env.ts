import { defineEnvVars } from '@sveltejs/kit/env';
import {
	parseAlpacaDataFeed,
	parseAlpacaPaper,
	type AlpacaDataFeed
} from '#lib/server/alpaca/config.ts';

export const variables = defineEnvVars({
	DATABASE_URL: {
		description: 'Legacy Node-server database connection string (removed in desktop Stage 6).',
		schema: (value) => value?.trim() || ':memory:'
	},
	ALPACA_API_KEY_ID: {
		description: 'Optional Alpaca Markets API key ID for US Stocks data.',
		schema: (value) => value?.trim() || undefined
	},
	ALPACA_API_SECRET_KEY: {
		description: 'Optional Alpaca Markets API secret key for US Stocks data.',
		schema: (value) => value?.trim() || undefined
	},
	ALPACA_DATA_FEED: {
		description: 'Alpaca US equity market data feed (delayed_sip | sip | iex).',
		schema: (value): AlpacaDataFeed => parseAlpacaDataFeed(value)
	},
	ALPACA_PAPER: {
		description: 'Whether to use the Alpaca paper Trading API (true | false).',
		schema: (value): boolean => parseAlpacaPaper(value)
	},
	KRAKEN_API_BASE_URL: {
		description: 'Optional internal/test override for the Kraken REST API base URL.',
		schema: (value) => value?.trim().replace(/\/+$/, '') || undefined
	},
	ALPACA_TRADING_BASE_URL: {
		description: 'Optional internal/test override for the Alpaca Trading API base URL.',
		schema: (value) => value?.trim().replace(/\/+$/, '') || undefined
	},
	ALPACA_DATA_BASE_URL: {
		description: 'Optional internal/test override for the Alpaca Market Data API base URL.',
		schema: (value) => value?.trim().replace(/\/+$/, '') || undefined
	}
});
