import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createPairService } from '#lib/server/pairs/service.ts';
import type { PairsResponse } from '#lib/types/market.ts';
import { handleGetPairs } from './handler';

describe('GET /api/pairs handler', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('returns ranked Kraken pairs and caches them in SQLite', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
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
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createPairService({ db, fetch: mockFetch, now: () => 1_700_000_000_000 });
		const response = await handleGetPairs(new URL('http://localhost/api/pairs'), service);

		expect(response.status).toBe(200);
		const body = (await response.json()) as PairsResponse;
		expect(body.stale).toBe(false);
		expect(body.syncedAt).toBe(1_700_000_000_000);
		expect(body.pairs.map((p) => p.displayName)).toEqual(['BTC/USD', 'ETH/EUR']);
	});

	it('filters pairs when optional q query parameter is provided', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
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
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createPairService({ db, fetch: mockFetch });
		const response = await handleGetPairs(new URL('http://localhost/api/pairs?q=eth'), service);

		expect(response.status).toBe(200);
		const body = (await response.json()) as PairsResponse;
		expect(body.pairs.map((p) => p.displayName)).toEqual(['ETH/EUR']);
	});

	it('returns 502 when Kraken fails and cache is empty', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Kraken offline'));
		const service = createPairService({ db, fetch: mockFetch });
		const response = await handleGetPairs(new URL('http://localhost/api/pairs'), service);

		expect(response.status).toBe(502);
		const body = (await response.json()) as { error: string };
		expect(body.error).toMatch(/Kraken offline/);
	});
});
