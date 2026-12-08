import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createPairService, PAIR_CATALOG_TTL_MS } from './service';

function makeAssetPairsResponse(
	result: Record<
		string,
		{
			altname: string;
			wsname: string;
			base: string;
			quote: string;
			pair_decimals: number;
			lot_decimals: number;
			status: string;
		}
	>
): Response {
	return new Response(JSON.stringify({ error: [], result }), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
}

describe('createPairService (Kraken HTTP seam + in-memory SQLite)', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('fetches active Kraken pairs on cold start, caches in SQLite, and serves cache within 24h TTL', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		let currentTime = 1_700_000_000_000;
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			makeAssetPairsResponse({
				XETHZEUR: {
					altname: 'ETHEUR',
					wsname: 'ETH/EUR',
					base: 'XETH',
					quote: 'ZEUR',
					pair_decimals: 2,
					lot_decimals: 8,
					status: 'online'
				},
				XXBTZUSD: {
					altname: 'XBTUSD',
					wsname: 'XBT/USD',
					base: 'XXBT',
					quote: 'ZUSD',
					pair_decimals: 1,
					lot_decimals: 8,
					status: 'online'
				}
			})
		);

		const service = createPairService({ db, fetch: mockFetch, now: () => currentTime });

		const first = await service.getPairs();
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(first.stale).toBe(false);
		expect(first.syncedAt).toBe(currentTime);
		expect(first.pairs.map((p) => p.displayName)).toEqual(['BTC/USD', 'ETH/EUR']);
		expect(first.pairs[0]).toMatchObject({
			id: 'XXBTZUSD',
			wsSymbol: 'BTC/USD',
			priceDecimals: 1,
			volumeDecimals: 8
		});

		// Advance 23h 59m — still within 24h TTL
		currentTime += PAIR_CATALOG_TTL_MS - 60_000;
		const second = await service.getPairs();
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(second.stale).toBe(false);
		expect(second.syncedAt).toBe(1_700_000_000_000);
		expect(second.pairs.map((p) => p.displayName)).toEqual(['BTC/USD', 'ETH/EUR']);
	});

	it('refreshes from Kraken once the 24h TTL expires and replaces stale catalog entries', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		let currentTime = 1_700_000_000_000;
		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeAssetPairsResponse({
					XXBTZUSD: {
						altname: 'XBTUSD',
						wsname: 'XBT/USD',
						base: 'XXBT',
						quote: 'ZUSD',
						pair_decimals: 1,
						lot_decimals: 8,
						status: 'online'
					}
				})
			)
			.mockResolvedValueOnce(
				makeAssetPairsResponse({
					XXBTZUSD: {
						altname: 'XBTUSD',
						wsname: 'XBT/USD',
						base: 'XXBT',
						quote: 'ZUSD',
						pair_decimals: 1,
						lot_decimals: 8,
						status: 'online'
					},
					SOLUSD: {
						altname: 'SOLUSD',
						wsname: 'SOL/USD',
						base: 'SOL',
						quote: 'USD',
						pair_decimals: 2,
						lot_decimals: 8,
						status: 'online'
					}
				})
			);

		const service = createPairService({ db, fetch: mockFetch, now: () => currentTime });

		await service.getPairs();
		expect(mockFetch).toHaveBeenCalledTimes(1);

		// Advance exactly 24h
		currentTime += PAIR_CATALOG_TTL_MS;
		const refreshed = await service.getPairs();

		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(refreshed.stale).toBe(false);
		expect(refreshed.syncedAt).toBe(currentTime);
		expect(refreshed.pairs.map((p) => p.displayName)).toEqual(['BTC/USD', 'SOL/USD']);
	});

	it('serves cached SQLite pairs flagged stale when Kraken fails after TTL expiry', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		let currentTime = 1_700_000_000_000;
		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeAssetPairsResponse({
					XXBTZUSD: {
						altname: 'XBTUSD',
						wsname: 'XBT/USD',
						base: 'XXBT',
						quote: 'ZUSD',
						pair_decimals: 1,
						lot_decimals: 8,
						status: 'online'
					}
				})
			)
			.mockRejectedValueOnce(new Error('Kraken timeout'));

		const service = createPairService({ db, fetch: mockFetch, now: () => currentTime });
		await service.getPairs();

		currentTime += PAIR_CATALOG_TTL_MS + 1000;
		const fallback = await service.getPairs();

		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(fallback.stale).toBe(true);
		expect(fallback.error).toMatch(/Kraken timeout/);
		expect(fallback.syncedAt).toBe(1_700_000_000_000);
		expect(fallback.pairs.map((p) => p.displayName)).toEqual(['BTC/USD']);
	});

	it('throws when Kraken fails and no cached pairs exist', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Network down'));
		const service = createPairService({ db, fetch: mockFetch });

		await expect(service.getPairs()).rejects.toThrow(/Network down/);
	});
});
