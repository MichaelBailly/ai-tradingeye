import { describe, expect, it, vi } from 'vitest';
import { fetchKrakenAssetPairs } from './pairs.ts';
import { KrakenApiError } from './client.ts';

describe('fetchKrakenAssetPairs', () => {
	it('fetches online spot pairs, normalizes XBT to BTC, and extracts precision metadata', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
						XXBTZUSD: {
							altname: 'XBTUSD',
							wsname: 'XBT/USD',
							base: 'XXBT',
							quote: 'ZUSD',
							pair_decimals: 1,
							lot_decimals: 8,
							status: 'online'
						},
						XETHZUSD: {
							altname: 'ETHUSD',
							wsname: 'ETH/USD',
							base: 'XETH',
							quote: 'ZUSD',
							pair_decimals: 2,
							lot_decimals: 8,
							status: 'online'
						},
						ETHXBT: {
							altname: 'ETHXBT',
							wsname: 'ETH/XBT',
							base: 'XETH',
							quote: 'XXBT',
							pair_decimals: 5,
							lot_decimals: 8,
							status: 'online'
						},
						XBTUSD_CANCEL: {
							altname: 'XBTUSDCANCEL',
							wsname: 'XBT/USD',
							base: 'XXBT',
							quote: 'ZUSD',
							pair_decimals: 1,
							lot_decimals: 8,
							status: 'cancel_only'
						},
						DARKPOOL: {
							altname: 'XBTUSD.d',
							base: 'XXBT',
							quote: 'ZUSD',
							pair_decimals: 1,
							lot_decimals: 8,
							status: 'online'
						}
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const pairs = await fetchKrakenAssetPairs({ fetch: mockFetch });

		expect(mockFetch).toHaveBeenCalledTimes(1);
		const firstCallArg = mockFetch.mock.calls[0]?.[0];
		const calledUrl = new URL(
			typeof firstCallArg === 'string'
				? firstCallArg
				: firstCallArg instanceof URL
					? firstCallArg.toString()
					: (firstCallArg?.url ?? '')
		);
		expect(calledUrl.origin + calledUrl.pathname).toBe(
			'https://api.kraken.com/0/public/AssetPairs'
		);

		expect(pairs).toEqual([
			{
				id: 'KRAKEN:BTC/USD',
				provider: 'kraken',
				assetClass: 'crypto',
				exchange: 'KRAKEN',
				symbol: 'BTC/USD',
				displayName: 'BTC/USD',
				base: 'BTC',
				quote: 'USD',
				wireSymbol: 'BTC/USD',
				priceDecimals: 1,
				volumeDecimals: 8
			},
			{
				id: 'KRAKEN:ETH/USD',
				provider: 'kraken',
				assetClass: 'crypto',
				exchange: 'KRAKEN',
				symbol: 'ETH/USD',
				displayName: 'ETH/USD',
				base: 'ETH',
				quote: 'USD',
				wireSymbol: 'ETH/USD',
				priceDecimals: 2,
				volumeDecimals: 8
			},
			{
				id: 'KRAKEN:ETH/BTC',
				provider: 'kraken',
				assetClass: 'crypto',
				exchange: 'KRAKEN',
				symbol: 'ETH/BTC',
				displayName: 'ETH/BTC',
				base: 'ETH',
				quote: 'BTC',
				wireSymbol: 'ETH/BTC',
				priceDecimals: 5,
				volumeDecimals: 8
			}
		]);
	});

	it('throws KrakenApiError when Kraken returns non-200 HTTP status', async () => {
		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

		await expect(fetchKrakenAssetPairs({ fetch: mockFetch })).rejects.toThrow(KrakenApiError);
	});

	it('throws KrakenApiError when Kraken returns API-level errors', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: ['EGeneral:Temporary lockout'],
					result: {}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		await expect(fetchKrakenAssetPairs({ fetch: mockFetch })).rejects.toThrow(
			/EGeneral:Temporary lockout/
		);
	});
});
