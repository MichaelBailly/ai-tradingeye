import { describe, expect, it } from 'vitest';
import {
	ALPACA_DATA_BASE_URL,
	ALPACA_LIVE_TRADING_BASE_URL,
	ALPACA_PAPER_TRADING_BASE_URL,
	createAlpacaConfig
} from './config.ts';

describe('createAlpacaConfig', () => {
	it('returns null when API key ID or secret key is missing or blank', () => {
		expect(createAlpacaConfig({})).toBeNull();
		expect(createAlpacaConfig({ apiKeyId: 'PK123' })).toBeNull();
		expect(createAlpacaConfig({ apiSecretKey: 'SECRET' })).toBeNull();
		expect(createAlpacaConfig({ apiKeyId: '   ', apiSecretKey: 'SECRET' })).toBeNull();
		expect(createAlpacaConfig({ apiKeyId: 'PK123', apiSecretKey: '' })).toBeNull();
	});

	it('defaults to delayed_sip feed and paper trading API when credentials are provided', () => {
		const config = createAlpacaConfig({
			apiKeyId: '  PK_TEST_KEY  ',
			apiSecretKey: '  SECRET_TEST_KEY  '
		});

		expect(config).toEqual({
			apiKeyId: 'PK_TEST_KEY',
			apiSecretKey: 'SECRET_TEST_KEY',
			dataFeed: 'delayed_sip',
			paper: true,
			tradingBaseUrl: ALPACA_PAPER_TRADING_BASE_URL,
			dataBaseUrl: ALPACA_DATA_BASE_URL
		});
	});

	it('supports sip and iex feeds and switches to live trading API when paper is false', () => {
		const sipLive = createAlpacaConfig({
			apiKeyId: 'AK_LIVE',
			apiSecretKey: 'LIVE_SECRET',
			dataFeed: 'SIP',
			paper: 'false'
		});

		expect(sipLive).toEqual({
			apiKeyId: 'AK_LIVE',
			apiSecretKey: 'LIVE_SECRET',
			dataFeed: 'sip',
			paper: false,
			tradingBaseUrl: ALPACA_LIVE_TRADING_BASE_URL,
			dataBaseUrl: ALPACA_DATA_BASE_URL
		});

		const iexPaper = createAlpacaConfig({
			apiKeyId: 'PK_PAPER',
			apiSecretKey: 'PAPER_SECRET',
			dataFeed: 'iex',
			paper: true
		});

		expect(iexPaper?.dataFeed).toBe('iex');
		expect(iexPaper?.paper).toBe(true);
		expect(iexPaper?.tradingBaseUrl).toBe(ALPACA_PAPER_TRADING_BASE_URL);
	});

	it('throws on invalid data feed or paper flag values', () => {
		expect(() =>
			createAlpacaConfig({
				apiKeyId: 'PK123',
				apiSecretKey: 'SECRET',
				dataFeed: 'polygon'
			})
		).toThrow(/ALPACA_DATA_FEED/i);

		expect(() =>
			createAlpacaConfig({
				apiKeyId: 'PK123',
				apiSecretKey: 'SECRET',
				paper: 'maybe'
			})
		).toThrow(/ALPACA_PAPER/i);
	});

	it('accepts optional tradingBaseUrl and dataBaseUrl overrides and strips trailing slashes', () => {
		const config = createAlpacaConfig({
			apiKeyId: 'PK123',
			apiSecretKey: 'SECRET',
			tradingBaseUrl: 'http://127.0.0.1:9100///',
			dataBaseUrl: '  http://127.0.0.1:9101/  '
		});

		expect(config?.tradingBaseUrl).toBe('http://127.0.0.1:9100');
		expect(config?.dataBaseUrl).toBe('http://127.0.0.1:9101');
	});
});
