import { describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from './config.ts';
import { fetchAlpacaAssets } from './assets.ts';
import { AlpacaApiError } from './client.ts';

function getRequestUrl(input: string | URL | Request): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

describe('fetchAlpacaAssets', () => {
	const paperConfig = createAlpacaConfig({
		apiKeyId: 'PK_TEST_123',
		apiSecretKey: 'SECRET_TEST_456'
	})!;

	const liveConfig = createAlpacaConfig({
		apiKeyId: 'AK_LIVE_123',
		apiSecretKey: 'LIVE_SECRET_456',
		paper: false
	})!;

	it('fetches active tradable us_equity assets from paper API and maps them to exchange-qualified Instruments', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify([
					{
						id: '1',
						class: 'us_equity',
						exchange: 'NASDAQ',
						symbol: 'AAPL',
						name: 'Apple Inc. Common Stock',
						status: 'active',
						tradable: true
					},
					{
						id: '2',
						class: 'us_equity',
						exchange: 'NYSE',
						symbol: 'BRK.B',
						name: 'Berkshire Hathaway Inc.',
						status: 'active',
						tradable: true
					},
					{
						id: '3',
						class: 'us_equity',
						exchange: 'ARCA',
						symbol: 'SPY',
						name: 'SPDR S&P 500 ETF Trust',
						status: 'active',
						tradable: true
					},
					{
						id: '4',
						class: 'us_equity',
						exchange: 'NASDAQ',
						symbol: 'DEAD',
						name: 'Inactive Co',
						status: 'inactive',
						tradable: true
					},
					{
						id: '5',
						class: 'us_equity',
						exchange: 'NYSE',
						symbol: 'NOTRAD',
						name: 'Non-tradable Co',
						status: 'active',
						tradable: false
					},
					{
						id: '6',
						class: 'crypto',
						exchange: 'CRYPTO',
						symbol: 'BTC/USD',
						name: 'Bitcoin',
						status: 'active',
						tradable: true
					}
				]),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const instruments = await fetchAlpacaAssets({ config: paperConfig, fetch: mockFetch });

		expect(mockFetch).toHaveBeenCalledTimes(1);
		const [url, init] = mockFetch.mock.calls[0];
		expect(getRequestUrl(url)).toBe(
			'https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity'
		);
		expect(init?.headers).toMatchObject({
			'APCA-API-KEY-ID': 'PK_TEST_123',
			'APCA-API-SECRET-KEY': 'SECRET_TEST_456',
			accept: 'application/json'
		});

		expect(instruments).toEqual([
			{
				id: 'NASDAQ:AAPL',
				provider: 'alpaca',
				assetClass: 'us_equity',
				exchange: 'NASDAQ',
				symbol: 'AAPL',
				displayName: 'Apple Inc. Common Stock',
				base: null,
				quote: null,
				wireSymbol: 'AAPL',
				priceDecimals: 2,
				volumeDecimals: 0
			},
			{
				id: 'NYSE:BRK.B',
				provider: 'alpaca',
				assetClass: 'us_equity',
				exchange: 'NYSE',
				symbol: 'BRK.B',
				displayName: 'Berkshire Hathaway Inc.',
				base: null,
				quote: null,
				wireSymbol: 'BRK.B',
				priceDecimals: 2,
				volumeDecimals: 0
			},
			{
				id: 'ARCA:SPY',
				provider: 'alpaca',
				assetClass: 'us_equity',
				exchange: 'ARCA',
				symbol: 'SPY',
				displayName: 'SPDR S&P 500 ETF Trust',
				base: null,
				quote: null,
				wireSymbol: 'SPY',
				priceDecimals: 2,
				volumeDecimals: 0
			}
		]);
	});

	it('uses the live Trading API endpoint when ALPACA_PAPER is false', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(JSON.stringify([]), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
		);

		await fetchAlpacaAssets({ config: liveConfig, fetch: mockFetch });

		expect(getRequestUrl(mockFetch.mock.calls[0][0])).toBe(
			'https://api.alpaca.markets/v2/assets?status=active&asset_class=us_equity'
		);
	});

	it('throws AlpacaApiError without leaking credentials on HTTP failure', async () => {
		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ message: 'forbidden' }), { status: 403 })
			);

		const error = await fetchAlpacaAssets({ config: paperConfig, fetch: mockFetch }).catch(
			(err: unknown) => err
		);

		expect(error).toBeInstanceOf(AlpacaApiError);
		expect((error as AlpacaApiError).status).toBe(403);
		expect((error as Error).message).not.toContain('PK_TEST_123');
		expect((error as Error).message).not.toContain('SECRET_TEST_456');
	});

	it('filters out active tradable us_equity assets on unsupported exchanges not owned by the Alpaca provider', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify([
					{
						id: '1',
						class: 'us_equity',
						exchange: 'NASDAQ',
						symbol: 'AAPL',
						name: 'Apple Inc.',
						status: 'active',
						tradable: true
					},
					{
						id: '2',
						class: 'us_equity',
						exchange: 'UNKNOWN_EXCH',
						symbol: 'UNSUP',
						name: 'Unsupported Exchange Corp',
						status: 'active',
						tradable: true
					}
				]),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const instruments = await fetchAlpacaAssets({ config: paperConfig, fetch: mockFetch });
		expect(instruments.map((item) => item.id)).toEqual(['NASDAQ:AAPL']);
	});
});
