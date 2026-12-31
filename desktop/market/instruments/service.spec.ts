import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '../alpaca/config.ts';
import { openDatabase } from '../../database.ts';
import { createKrakenProvider } from '../providers/kraken.ts';
import { createAlpacaProvider } from '../providers/alpaca.ts';
import { createProviderRegistry } from '../providers/registry.ts';
import { createInstrumentService, INSTRUMENT_CATALOG_TTL_MS } from './service.ts';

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

describe('createInstrumentService (Provider registry + in-memory SQLite)', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('fetches active Kraken instruments on cold start, caches in SQLite, and serves cache within 24h TTL', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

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

		const service = createInstrumentService({
			db,
			registry: createProviderRegistry([createKrakenProvider({ fetch: mockFetch })]),
			now: () => currentTime
		});

		const first = await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(first.stale).toBe(false);
		expect(first.syncedAt).toBe(currentTime);
		expect(first.instruments.map((i) => i.id)).toEqual(['KRAKEN:BTC/USD', 'KRAKEN:ETH/EUR']);
		expect(first.instruments[0]).toMatchObject({
			id: 'KRAKEN:BTC/USD',
			provider: 'kraken',
			assetClass: 'crypto',
			exchange: 'KRAKEN',
			symbol: 'BTC/USD',
			wireSymbol: 'BTC/USD',
			priceDecimals: 1,
			volumeDecimals: 8
		});

		// Advance 23h 59m — still within 24h TTL
		currentTime += INSTRUMENT_CATALOG_TTL_MS - 60_000;
		const second = await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(second.stale).toBe(false);
		expect(second.syncedAt).toBe(1_700_000_000_000);
		expect(second.instruments.map((i) => i.id)).toEqual(['KRAKEN:BTC/USD', 'KRAKEN:ETH/EUR']);
	});

	it('refreshes from Kraken once the 24h TTL expires and replaces stale catalog entries', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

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

		const service = createInstrumentService({
			db,
			registry: createProviderRegistry([createKrakenProvider({ fetch: mockFetch })]),
			now: () => currentTime
		});

		await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(1);

		// Advance exactly 24h
		currentTime += INSTRUMENT_CATALOG_TTL_MS;
		const refreshed = await service.getInstruments();

		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(refreshed.stale).toBe(false);
		expect(refreshed.syncedAt).toBe(currentTime);
		expect(refreshed.instruments.map((i) => i.id)).toEqual(['KRAKEN:BTC/USD', 'KRAKEN:SOL/USD']);
	});

	it('serves cached SQLite instruments flagged stale when Kraken fails after TTL expiry', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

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

		const service = createInstrumentService({
			db,
			registry: createProviderRegistry([createKrakenProvider({ fetch: mockFetch })]),
			now: () => currentTime
		});
		await service.getInstruments();

		currentTime += INSTRUMENT_CATALOG_TTL_MS + 1000;
		const fallback = await service.getInstruments();

		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(fallback.stale).toBe(true);
		expect(fallback.error).toMatch(/Kraken timeout/);
		expect(fallback.syncedAt).toBe(1_700_000_000_000);
		expect(fallback.instruments.map((i) => i.id)).toEqual(['KRAKEN:BTC/USD']);
	});

	it('throws when Kraken fails and no cached instruments exist', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Network down'));
		const service = createInstrumentService({
			db,
			registry: createProviderRegistry([createKrakenProvider({ fetch: mockFetch })])
		});

		await expect(service.getInstruments()).rejects.toThrow(/Network down/);
	});

	it('exposes Alpaca as unavailable in catalog metadata when credentials are not configured', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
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
		);

		const service = createInstrumentService({
			db,
			registry: createProviderRegistry([createKrakenProvider({ fetch: mockFetch })])
		});
		const result = await service.getInstruments();

		expect(result.providers).toMatchObject({
			kraken: { available: true },
			alpaca: {
				available: false,
				reason: expect.stringMatching(/Provider Settings/)
			}
		});
	});

	it('syncs and caches Alpaca US Stocks alongside Kraken Pairs with 24h TTL and stale fallback', async () => {
		const db = openDatabase(':memory:');
		openClients.push(db);

		let currentTime = 1_700_000_000_000;
		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST'
		})!;

		let alpacaFails = false;
		const mockFetch = vi.fn<typeof fetch>().mockImplementation((input) => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('api.kraken.com')) {
				return Promise.resolve(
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
				);
			}
			if (url.includes('paper-api.alpaca.markets/v2/assets')) {
				if (alpacaFails) {
					return Promise.reject(new Error('Alpaca rate limited'));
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
			}
			return Promise.reject(new Error(`Unexpected URL: ${url}`));
		});

		const registry = createProviderRegistry([
			createKrakenProvider({ fetch: mockFetch }),
			createAlpacaProvider({ fetch: mockFetch, config: alpacaConfig })
		]);
		const service = createInstrumentService({ db, registry, now: () => currentTime });

		const first = await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(first.stale).toBe(false);
		expect(first.providers).toMatchObject({
			kraken: { available: true },
			alpaca: { available: true }
		});
		expect(first.instruments.map((i) => i.id)).toContain('KRAKEN:BTC/USD');
		expect(first.instruments.map((i) => i.id)).toContain('NASDAQ:AAPL');
		expect(first.instruments.map((i) => i.id)).toContain('ARCA:SPY');

		// Within 24h TTL: served from SQLite without upstream calls
		currentTime += INSTRUMENT_CATALOG_TTL_MS - 60_000;
		const cached = await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(cached.stale).toBe(false);
		expect(cached.instruments.map((i) => i.id)).toContain('NASDAQ:AAPL');

		// After 24h TTL: Alpaca fails, serves stale cached US Stocks alongside fresh Kraken
		currentTime += 120_000;
		alpacaFails = true;
		const fallback = await service.getInstruments();
		expect(mockFetch).toHaveBeenCalledTimes(4);
		expect(fallback.stale).toBe(true);
		expect(fallback.error).toMatch(/Alpaca rate limited/);
		expect(fallback.instruments.map((i) => i.id)).toContain('KRAKEN:BTC/USD');
		expect(fallback.instruments.map((i) => i.id)).toContain('NASDAQ:AAPL');
	});
});
