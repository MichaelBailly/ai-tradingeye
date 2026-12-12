import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from '#lib/server/alpaca/config.ts';
import { createDb } from '#lib/server/db/factory.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { createDefaultProviderRegistry } from '#lib/server/providers/registry.ts';
import { handleGetCandles } from './handler';

describe('GET /api/candles handler', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('defaults to KRAKEN:BTC/USD and 1D when query parameters are omitted', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
						XXBTZUSD: [[1704067200, '42000', '44000', '41500', '43500', '43000', '1500', 1000]],
						last: 1704067200
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createCandleService({ db, fetch: mockFetch });
		const response = await handleGetCandles(new URL('http://localhost/api/candles'), service);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			instrument: string;
			timeframe: string;
			stale: boolean;
			candles: Array<{ openTime: number }>;
		};
		expect(body.instrument).toBe('KRAKEN:BTC/USD');
		expect(body.timeframe).toBe('1D');
		expect(body.stale).toBe(false);
		expect(body.candles).toHaveLength(1);
	});

	it('returns 400 for unsupported timeframe query parameter', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const service = createCandleService({ db, fetch: vi.fn<typeof fetch>() });
		const response = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=KRAKEN:BTC/USD&tf=5m'),
			service
		);

		expect(response.status).toBe(400);
	});

	it('returns 502 when upstream fails and no cached candles exist', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Kraken unreachable'));
		const service = createCandleService({ db, fetch: mockFetch });
		const response = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=KRAKEN:BTC/USD&tf=1D'),
			service
		);

		expect(response.status).toBe(502);
		const body = (await response.json()) as { error: string };
		expect(body.error).toMatch(/Kraken unreachable/);
	});

	it('serves synthesized 1M Candles and normalizes hyphenated pair query param', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const jan1 = Date.UTC(2024, 0, 1) / 1000;
		const jan20 = Date.UTC(2024, 0, 20) / 1000;
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
						XXBTZUSD: [
							[jan1, '42000', '45000', '41000', '43000', '43000', '100', 50],
							[jan20, '43000', '46000', '40000', '44500', '43500', '150', 60]
						],
						last: jan20
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createCandleService({ db, fetch: mockFetch });
		const response = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=KRAKEN:BTC-USD&tf=1M'),
			service
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			instrument: string;
			timeframe: string;
			candles: Array<{
				openTime: number;
				open: number;
				high: number;
				low: number;
				close: number;
				volume: number;
			}>;
		};
		expect(body.instrument).toBe('KRAKEN:BTC/USD');
		expect(body.timeframe).toBe('1M');
		expect(body.candles).toEqual([
			{
				openTime: jan1,
				open: 42000,
				high: 46000,
				low: 40000,
				close: 44500,
				volume: 250,
				isClosed: true
			}
		]);
	});

	it('serves Alpaca US Stock native 1M bars with delayed_sip clamping, adjustment=split, and stale-cache fallback', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST',
			dataFeed: 'delayed_sip'
		})!;
		let currentNowMs = Date.UTC(2024, 5, 10, 18, 0, 0);

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						bars: {
							AAPL: [
								{
									t: '2024-04-01T04:00:00Z',
									o: 170.0,
									h: 178.5,
									l: 164.08,
									c: 170.33,
									v: 1200000000
								},
								{
									t: '2024-05-01T04:00:00Z',
									o: 169.58,
									h: 193.0,
									l: 169.11,
									c: 192.25,
									v: 1300000000
								}
							]
						},
						next_page_token: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ message: 'rate limit' }), { status: 429 })
			);

		const registry = createDefaultProviderRegistry({
			fetch: mockFetch,
			alpacaConfig,
			now: () => currentNowMs
		});
		const service = createCandleService({
			db,
			registry,
			now: () => currentNowMs,
			cacheTtlMs: 30_000
		});

		const firstRes = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=NASDAQ:AAPL&tf=1M'),
			service
		);
		expect(firstRes.status).toBe(200);
		const firstBody = (await firstRes.json()) as {
			instrument: string;
			timeframe: string;
			stale: boolean;
			candles: Array<{ openTime: number; close: number; isClosed: boolean }>;
		};
		expect(firstBody.instrument).toBe('NASDAQ:AAPL');
		expect(firstBody.timeframe).toBe('1M');
		expect(firstBody.stale).toBe(false);
		expect(firstBody.candles).toHaveLength(2);
		expect(firstBody.candles.map((c) => c.close)).toEqual([170.33, 192.25]);

		const firstCallInput = mockFetch.mock.calls[0]?.[0];
		const rawCalledUrl =
			typeof firstCallInput === 'string'
				? firstCallInput
				: firstCallInput instanceof URL
					? firstCallInput.href
					: (firstCallInput?.url ?? '');
		const calledUrl = new URL(rawCalledUrl);
		expect(calledUrl.pathname).toBe('/v2/stocks/bars');
		expect(calledUrl.searchParams.get('timeframe')).toBe('1Month');
		expect(calledUrl.searchParams.get('adjustment')).toBe('split');
		expect(calledUrl.searchParams.get('feed')).toBe('sip');
		expect(calledUrl.searchParams.get('end')).toBe(
			new Date(currentNowMs - 16 * 60 * 1000).toISOString()
		);

		// Expire TTL and fail upstream -> should serve stale cached SQLite candles
		currentNowMs += 60_000;
		const staleRes = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=NASDAQ:AAPL&tf=1M'),
			service
		);
		expect(staleRes.status).toBe(200);
		const staleBody = (await staleRes.json()) as {
			stale: boolean;
			error?: string;
			candles: Array<{ close: number }>;
		};
		expect(staleBody.stale).toBe(true);
		expect(staleBody.error).toMatch(/429/);
		expect(staleBody.candles.map((c) => c.close)).toEqual([170.33, 192.25]);
	});

	it('purges cached SQLite rows and re-fetches cleanly when incremental overlap detects a stock split', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const alpacaConfig = createAlpacaConfig({
			apiKeyId: 'PK_TEST',
			apiSecretKey: 'SECRET_TEST',
			dataFeed: 'delayed_sip'
		})!;
		let currentNowMs = Date.UTC(2024, 5, 11, 18, 0, 0);

		const mockFetch = vi
			.fn<typeof fetch>()
			// 1) Initial pre-split fetch (e.g. NVDA before 10:1 split)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						bars: {
							NVDA: [
								{ t: '2024-06-06T04:00:00Z', o: 1200, h: 1220, l: 1190, c: 1210, v: 40000000 },
								{ t: '2024-06-07T04:00:00Z', o: 1210, h: 1215, l: 1180, c: 1208.8, v: 41000000 }
							]
						},
						next_page_token: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			)
			// 2) Incremental refresh overlapping 2024-06-07 returns post-split close (120.88 vs cached 1208.8)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						bars: {
							NVDA: [
								{ t: '2024-06-07T04:00:00Z', o: 121, h: 121.5, l: 118, c: 120.88, v: 410000000 },
								{
									t: '2024-06-10T04:00:00Z',
									o: 120.37,
									h: 123.1,
									l: 117.01,
									c: 121.79,
									v: 314000000
								}
							]
						},
						next_page_token: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			)
			// 3) Full re-fetch after split invalidation returns full split-adjusted history
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						bars: {
							NVDA: [
								{ t: '2024-06-06T04:00:00Z', o: 120, h: 122, l: 119, c: 121, v: 400000000 },
								{ t: '2024-06-07T04:00:00Z', o: 121, h: 121.5, l: 118, c: 120.88, v: 410000000 },
								{
									t: '2024-06-10T04:00:00Z',
									o: 120.37,
									h: 123.1,
									l: 117.01,
									c: 121.79,
									v: 314000000
								}
							]
						},
						next_page_token: null
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);

		const registry = createDefaultProviderRegistry({
			fetch: mockFetch,
			alpacaConfig,
			now: () => currentNowMs
		});
		const service = createCandleService({
			db,
			registry,
			now: () => currentNowMs,
			cacheTtlMs: 30_000
		});

		const initialRes = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=NASDAQ:NVDA&tf=1D'),
			service
		);
		expect(initialRes.status).toBe(200);
		const initialBody = (await initialRes.json()) as { candles: Array<{ close: number }> };
		expect(initialBody.candles.map((c) => c.close)).toEqual([1210, 1208.8]);

		// Advance past TTL to trigger incremental refresh
		currentNowMs += 60_000;
		const refreshedRes = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=NASDAQ:NVDA&tf=1D'),
			service
		);
		expect(refreshedRes.status).toBe(200);
		const refreshedBody = (await refreshedRes.json()) as {
			stale: boolean;
			candles: Array<{ close: number }>;
		};
		expect(mockFetch).toHaveBeenCalledTimes(3);
		expect(refreshedBody.stale).toBe(false);
		expect(refreshedBody.candles.map((c) => c.close)).toEqual([121, 120.88, 121.79]);

		// Confirm SQLite cache itself has only post-split rows by forcing stale fallback
		currentNowMs += 60_000;
		mockFetch.mockRejectedValueOnce(new Error('Alpaca offline'));
		const staleRes = await handleGetCandles(
			new URL('http://localhost/api/candles?instrument=NASDAQ:NVDA&tf=1D'),
			service
		);
		const staleBody = (await staleRes.json()) as {
			stale: boolean;
			candles: Array<{ close: number }>;
		};
		expect(staleBody.stale).toBe(true);
		expect(staleBody.candles.map((c) => c.close)).toEqual([121, 120.88, 121.79]);
	});
});
