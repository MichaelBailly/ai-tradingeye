import { defineEnvVars } from '@sveltejs/kit/env';
import {
	parseAlpacaDataFeed,
	parseAlpacaPaper,
	type AlpacaDataFeed
} from '#lib/server/alpaca/config.ts';

export const variables = defineEnvVars({
	DATABASE_URL: { description: 'The database connection string.' },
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
	}
});
