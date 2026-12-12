import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import { createDb } from '#lib/server/db/factory.ts';
import { createInstrumentService } from '#lib/server/instruments/service.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
import type { InstrumentsResponse } from '#lib/types/market.ts';
import { handleGetInstruments } from './handler';

describe('GET /api/instruments handler', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('returns ranked Kraken instruments and caches them in SQLite', async () => {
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

		const service = createInstrumentService({ db, fetch: mockFetch, now: () => 1_700_000_000_000 });
		const response = await handleGetInstruments(
			new URL('http://localhost/api/instruments'),
			service
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as InstrumentsResponse;
		expect(body.stale).toBe(false);
		expect(body.syncedAt).toBe(1_700_000_000_000);
		expect(body.instruments.map((i) => i.id)).toEqual(['KRAKEN:BTC/USD', 'KRAKEN:ETH/EUR']);
	});

	it('filters instruments when optional q query parameter is provided', async () => {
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

		const service = createInstrumentService({ db, fetch: mockFetch });
		const response = await handleGetInstruments(
			new URL('http://localhost/api/instruments?q=eth'),
			service
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as InstrumentsResponse;
		expect(body.instruments.map((i) => i.id)).toEqual(['KRAKEN:ETH/EUR']);
	});

	it('returns 502 when Kraken fails and cache is empty', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Kraken offline'));
		const service = createInstrumentService({ db, fetch: mockFetch });
		const response = await handleGetInstruments(
			new URL('http://localhost/api/instruments'),
			service
		);

		expect(response.status).toBe(502);
		const body = (await response.json()) as { error: string };
		expect(body.error).toMatch(/Kraken offline/);
	});

	it('exposes alpaca unavailable metadata when Alpaca credentials are not configured', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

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
						}
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createInstrumentService({ db, fetch: mockFetch });
		const response = await handleGetInstruments(
			new URL('http://localhost/api/instruments'),
			service
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as InstrumentsResponse;
		expect(body.providers?.kraken?.available).toBe(true);
		expect(body.providers?.alpaca?.available).toBe(false);
		expect(body.providers?.alpaca?.reason).toMatch(/ALPACA_API_KEY_ID/);
	});

	it('returns Kraken + Alpaca instruments and matches company-name search queries via ?q=', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST'
		})!;

		const mockFetch = vi.fn<typeof fetch>().mockImplementation((input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('api.kraken.com')) {
				return Promise.resolve(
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
								}
							}
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(
				new Response(
					JSON.stringify([
						{
							class: 'us_equity',
							exchange: 'NASDAQ',
							symbol: 'AAPL',
							name: 'Apple Inc.',
							status: 'active',
							tradable: true
						},
						{
							class: 'us_equity',
							exchange: 'ARCA',
							symbol: 'SPY',
							name: 'SPDR S&P 500 ETF Trust',
							status: 'active',
							tradable: true
						}
					]),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const registry = createDefaultProviderRegistry({ fetch: mockFetch, alpacaConfig });
		const service = createInstrumentService({ db, registry });

		const response = await handleGetInstruments(
			new URL('http://localhost/api/instruments?q=Apple'),
			service
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as InstrumentsResponse;
		expect(body.providers?.alpaca?.available).toBe(true);
		expect(body.instruments.map((i) => i.id)).toEqual(['NASDAQ:AAPL']);
	});
});
