import { describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_KRAKEN_API_BASE_URL,
	fetchKrakenOhlc,
	getKrakenApiBaseUrl,
	KrakenApiError
} from './client';

function makeJsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function getCalledUrl(mockFetch: ReturnType<typeof vi.fn<typeof fetch>>): URL {
	const input = mockFetch.mock.calls[0]?.[0];
	if (typeof input === 'string') return new URL(input);
	if (input instanceof URL) return input;
	if (input instanceof Request) return new URL(input.url);
	throw new Error('Unexpected fetch input');
}

describe('fetchKrakenOhlc', () => {
	it('fetches OHLC candles for BTC/USD 1D and marks candles after `last` as Forming Candle', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			makeJsonResponse({
				error: [],
				result: {
					XXBTZUSD: [
						[1704067200, '42280.1', '44184.0', '42180.5', '44179.9', '43100.0', '2150.5', 42000],
						[1704153600, '44179.9', '45900.0', '44100.0', '44950.2', '45100.0', '3100.25', 51000],
						[1704240000, '44950.2', '45500.0', '42600.0', '42848.0', '43800.0', '1200.75', 25000]
					],
					last: 1704153600
				}
			})
		);

		const result = await fetchKrakenOhlc({
			pair: 'BTC/USD',
			timeframe: '1D',
			fetch: mockFetch
		});

		expect(mockFetch).toHaveBeenCalledTimes(1);
		const calledUrl = getCalledUrl(mockFetch);
		expect(calledUrl.origin + calledUrl.pathname).toBe('https://api.kraken.com/0/public/OHLC');
		expect(calledUrl.searchParams.get('pair')).toBe('BTC/USD');
		expect(calledUrl.searchParams.get('interval')).toBe('1440');

		expect(result.last).toBe(1704153600);
		expect(result.candles).toEqual([
			{
				openTime: 1704067200,
				open: 42280.1,
				high: 44184.0,
				low: 42180.5,
				close: 44179.9,
				volume: 2150.5,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 44179.9,
				high: 45900.0,
				low: 44100.0,
				close: 44950.2,
				volume: 3100.25,
				isClosed: true
			},
			{
				openTime: 1704240000,
				open: 44950.2,
				high: 45500.0,
				low: 42600.0,
				close: 42848.0,
				volume: 1200.75,
				isClosed: false
			}
		]);
	});

	it('forwards `since` query parameter when provided', async () => {
		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			makeJsonResponse({
				error: [],
				result: {
					XXBTZUSD: [],
					last: 1704153600
				}
			})
		);

		await fetchKrakenOhlc({
			pair: 'BTC/USD',
			timeframe: '1D',
			since: 1704067200,
			fetch: mockFetch
		});

		const calledUrl = getCalledUrl(mockFetch);
		expect(calledUrl.searchParams.get('since')).toBe('1704067200');
	});

	it('throws KrakenApiError on HTTP 429 rate-limit or Kraken error payload', async () => {
		const rateLimitFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(makeJsonResponse({ error: ['EAPI:Rate limit exceeded'] }, 429));

		await expect(
			fetchKrakenOhlc({ pair: 'BTC/USD', timeframe: '1D', fetch: rateLimitFetch })
		).rejects.toThrow(KrakenApiError);

		const apiErrorFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(makeJsonResponse({ error: ['EQuery:Unknown asset pair'] }, 200));

		await expect(
			fetchKrakenOhlc({ pair: 'FAKE/USD', timeframe: '1D', fetch: apiErrorFetch })
		).rejects.toThrow(/Unknown asset pair/);
	});

	it('resolves KRAKEN_API_BASE_URL override when set and defaults to api.kraken.com', () => {
		expect(getKrakenApiBaseUrl({})).toBe(DEFAULT_KRAKEN_API_BASE_URL);
		expect(getKrakenApiBaseUrl({ KRAKEN_API_BASE_URL: '  http://127.0.0.1:9200/  ' })).toBe(
			'http://127.0.0.1:9200'
		);
	});
});
