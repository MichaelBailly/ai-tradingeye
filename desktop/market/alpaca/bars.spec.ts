import { describe, expect, it, vi } from 'vitest';
import { createAlpacaConfig } from './config.ts';
import { fetchAlpacaBars } from './bars.ts';

function getRequestUrl(input: string | URL | Request): URL {
	if (typeof input === 'string') return new URL(input);
	if (input instanceof URL) return input;
	return new URL(input.url);
}

function makeBarsResponse(
	symbol: string,
	bars: Array<{ t: string; o: number; h: number; l: number; c: number; v: number }>,
	nextPageToken: string | null = null
): Response {
	return new Response(
		JSON.stringify({
			bars: { [symbol]: bars },
			next_page_token: nextPageToken
		}),
		{
			status: 200,
			headers: { 'content-type': 'application/json' }
		}
	);
}

describe('fetchAlpacaBars', () => {
	const delayedSipConfig = createAlpacaConfig({
		apiKeyId: 'PK_TEST_123',
		apiSecretKey: 'SECRET_TEST_456',
		dataFeed: 'delayed_sip'
	})!;

	const sipConfig = createAlpacaConfig({
		apiKeyId: 'PK_TEST_123',
		apiSecretKey: 'SECRET_TEST_456',
		dataFeed: 'sip'
	})!;

	const iexConfig = createAlpacaConfig({
		apiKeyId: 'PK_TEST_123',
		apiSecretKey: 'SECRET_TEST_456',
		dataFeed: 'iex'
	})!;

	it('requests native Alpaca timeframes with adjustment=split and maps feed (sip for delayed_sip/sip, iex for iex)', async () => {
		const nowMs = Date.UTC(2024, 5, 10, 18, 0, 0); // 2024-06-10T18:00:00Z
		const cases = [
			{
				timeframe: '1H' as const,
				alpacaTf: '1Hour',
				config: delayedSipConfig,
				expectedFeed: 'sip'
			},
			{ timeframe: '4H' as const, alpacaTf: '4Hour', config: sipConfig, expectedFeed: 'sip' },
			{ timeframe: '1D' as const, alpacaTf: '1Day', config: iexConfig, expectedFeed: 'iex' },
			{
				timeframe: '1W' as const,
				alpacaTf: '1Week',
				config: delayedSipConfig,
				expectedFeed: 'sip'
			},
			{
				timeframe: '1M' as const,
				alpacaTf: '1Month',
				config: delayedSipConfig,
				expectedFeed: 'sip'
			}
		];

		for (const testCase of cases) {
			const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
				makeBarsResponse('BRK.B', [
					{
						t: '2024-05-01T14:00:00Z',
						o: 400.1,
						h: 405.5,
						l: 398.2,
						c: 403.75,
						v: 1234567
					}
				])
			);

			const result = await fetchAlpacaBars({
				config: testCase.config,
				symbol: 'BRK.B',
				timeframe: testCase.timeframe,
				fetch: mockFetch,
				now: () => nowMs
			});

			expect(mockFetch).toHaveBeenCalledTimes(1);
			const url = getRequestUrl(mockFetch.mock.calls[0][0]);
			expect(url.origin + url.pathname).toBe('https://data.alpaca.markets/v2/stocks/bars');
			expect(url.searchParams.get('symbols')).toBe('BRK.B');
			expect(url.searchParams.get('timeframe')).toBe(testCase.alpacaTf);
			expect(url.searchParams.get('adjustment')).toBe('split');
			expect(url.searchParams.get('feed')).toBe(testCase.expectedFeed);
			expect(url.searchParams.get('sort')).toBe('asc');

			expect(result.candles).toEqual([
				{
					openTime: Date.UTC(2024, 4, 1, 14, 0, 0) / 1000,
					open: 400.1,
					high: 405.5,
					low: 398.2,
					close: 403.75,
					volume: 1234567,
					isClosed: true
				}
			]);
		}
	});

	it('clamps end behind the 15-minute delay boundary for delayed_sip and uses bounded initial lookbacks', async () => {
		const nowMs = Date.UTC(2024, 5, 10, 18, 0, 0); // 2024-06-10T18:00:00Z
		const expectedDelayedEnd = new Date(nowMs - 16 * 60 * 1000).toISOString();
		const expectedRealtimeEnd = new Date(nowMs).toISOString();

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockImplementation(() => Promise.resolve(makeBarsResponse('AAPL', [])));

		await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1H',
			fetch: mockFetch,
			now: () => nowMs
		});
		const delayed1HUrl = getRequestUrl(mockFetch.mock.calls[0][0]);
		expect(delayed1HUrl.searchParams.get('end')).toBe(expectedDelayedEnd);
		const start1HMs = Date.parse(delayed1HUrl.searchParams.get('start') ?? '');
		const lookback1HDays = (Date.parse(expectedDelayedEnd) - start1HMs) / (86400 * 1000);
		expect(lookback1HDays).toBeGreaterThanOrEqual(120);
		expect(lookback1HDays).toBeLessThanOrEqual(140);

		await fetchAlpacaBars({
			config: sipConfig,
			symbol: 'AAPL',
			timeframe: '4H',
			fetch: mockFetch,
			now: () => nowMs
		});
		const sip4HUrl = getRequestUrl(mockFetch.mock.calls[1][0]);
		expect(sip4HUrl.searchParams.get('end')).toBe(expectedRealtimeEnd);
		const lookback4HDays =
			(nowMs - Date.parse(sip4HUrl.searchParams.get('start') ?? '')) / (86400 * 1000);
		expect(lookback4HDays).toBeGreaterThanOrEqual(360);
		expect(lookback4HDays).toBeLessThanOrEqual(370);

		await fetchAlpacaBars({
			config: iexConfig,
			symbol: 'AAPL',
			timeframe: '1D',
			fetch: mockFetch,
			now: () => nowMs
		});
		const iex1DUrl = getRequestUrl(mockFetch.mock.calls[2][0]);
		expect(iex1DUrl.searchParams.get('end')).toBe(expectedRealtimeEnd);
		const lookback1DDays =
			(nowMs - Date.parse(iex1DUrl.searchParams.get('start') ?? '')) / (86400 * 1000);
		expect(lookback1DDays).toBeGreaterThanOrEqual(5 * 365 - 5);
		expect(lookback1DDays).toBeLessThanOrEqual(5 * 365 + 5);

		await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1W',
			fetch: mockFetch,
			now: () => nowMs
		});
		const delayed1WUrl = getRequestUrl(mockFetch.mock.calls[3][0]);
		const lookback1WDays =
			(Date.parse(expectedDelayedEnd) - Date.parse(delayed1WUrl.searchParams.get('start') ?? '')) /
			(86400 * 1000);
		expect(lookback1WDays).toBeGreaterThanOrEqual(10 * 365 - 5);
		expect(lookback1WDays).toBeLessThanOrEqual(10 * 365 + 5);

		// Incremental refresh with since uses since timestamp as start
		const sinceSeconds = Date.UTC(2024, 5, 7, 4, 0, 0) / 1000;
		await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1D',
			since: sinceSeconds,
			fetch: mockFetch,
			now: () => nowMs
		});
		const incrementalUrl = getRequestUrl(mockFetch.mock.calls[4][0]);
		expect(incrementalUrl.searchParams.get('start')).toBe(
			new Date(sinceSeconds * 1000).toISOString()
		);
		expect(incrementalUrl.searchParams.get('end')).toBe(expectedDelayedEnd);
	});

	it('filters 1H and 4H bars to Regular Trading Hours (09:30-16:00 America/New_York) across EST and EDT', async () => {
		const nowMs = Date.UTC(2024, 7, 1, 18, 0, 0);
		const bar = (t: string, price: number) => ({
			t,
			o: price,
			h: price + 1,
			l: price - 1,
			c: price,
			v: 1000
		});

		const mockFetch = vi
			.fn<typeof fetch>()
			// 1H across EST (2024-01-16, UTC-5) and EDT (2024-07-16, UTC-4)
			.mockResolvedValueOnce(
				makeBarsResponse('AAPL', [
					bar('2024-01-16T13:00:00Z', 180), // 08:00 EST -> pre-market (exclude)
					bar('2024-01-16T14:00:00Z', 181), // 09:00 EST -> overlaps 09:30-10:00 (keep)
					bar('2024-01-16T20:00:00Z', 182), // 15:00 EST -> 15:00-16:00 (keep)
					bar('2024-01-16T21:00:00Z', 183), // 16:00 EST -> after-hours (exclude)
					bar('2024-07-16T12:00:00Z', 220), // 08:00 EDT -> pre-market (exclude)
					bar('2024-07-16T13:00:00Z', 221), // 09:00 EDT -> overlaps 09:30-10:00 (keep)
					bar('2024-07-16T19:00:00Z', 222), // 15:00 EDT -> 15:00-16:00 (keep)
					bar('2024-07-16T20:00:00Z', 223) // 16:00 EDT -> after-hours (exclude)
				])
			)
			// 4H in EDT (2024-07-16, UTC-4)
			.mockResolvedValueOnce(
				makeBarsResponse('AAPL', [
					bar('2024-07-16T08:00:00Z', 219), // 04:00-08:00 EDT -> pre-market (exclude)
					bar('2024-07-16T12:00:00Z', 220), // 08:00-12:00 EDT -> overlaps 09:30-12:00 (keep)
					bar('2024-07-16T16:00:00Z', 221), // 12:00-16:00 EDT -> RTH (keep)
					bar('2024-07-16T20:00:00Z', 222) // 16:00-20:00 EDT -> after-hours (exclude)
				])
			)
			// 1D bar stamped at midnight ET (04:00Z) should not be filtered
			.mockResolvedValueOnce(makeBarsResponse('AAPL', [bar('2024-07-16T04:00:00Z', 225)]));

		const hourly = await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1H',
			fetch: mockFetch,
			now: () => nowMs
		});
		expect(hourly.candles.map((c) => new Date(c.openTime * 1000).toISOString())).toEqual([
			'2024-01-16T14:00:00.000Z',
			'2024-01-16T20:00:00.000Z',
			'2024-07-16T13:00:00.000Z',
			'2024-07-16T19:00:00.000Z'
		]);

		const fourHour = await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '4H',
			fetch: mockFetch,
			now: () => nowMs
		});
		expect(fourHour.candles.map((c) => new Date(c.openTime * 1000).toISOString())).toEqual([
			'2024-07-16T12:00:00.000Z',
			'2024-07-16T16:00:00.000Z'
		]);

		const daily = await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1D',
			fetch: mockFetch,
			now: () => nowMs
		});
		expect(daily.candles).toHaveLength(1);
	});

	it('paginates via next_page_token within the window and marks in-progress bar as forming', async () => {
		const nowMs = Date.UTC(2024, 5, 10, 16, 30, 0); // 12:30 EDT; delayed end = 16:14Z (12:14 EDT)
		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeBarsResponse(
					'AAPL',
					[
						{ t: '2024-06-10T14:00:00Z', o: 190, h: 192, l: 189, c: 191, v: 500000 },
						{ t: '2024-06-10T15:00:00Z', o: 191, h: 193, l: 190, c: 192, v: 600000 }
					],
					'TOKEN_PAGE_2'
				)
			)
			.mockResolvedValueOnce(
				makeBarsResponse(
					'AAPL',
					[{ t: '2024-06-10T16:00:00Z', o: 192, h: 194, l: 191.5, c: 193.25, v: 250000 }],
					null
				)
			);

		const result = await fetchAlpacaBars({
			config: delayedSipConfig,
			symbol: 'AAPL',
			timeframe: '1H',
			fetch: mockFetch,
			now: () => nowMs
		});

		expect(mockFetch).toHaveBeenCalledTimes(2);
		const firstUrl = getRequestUrl(mockFetch.mock.calls[0][0]);
		const secondUrl = getRequestUrl(mockFetch.mock.calls[1][0]);
		expect(firstUrl.searchParams.get('page_token')).toBeNull();
		expect(secondUrl.searchParams.get('page_token')).toBe('TOKEN_PAGE_2');

		expect(result.candles).toHaveLength(3);
		expect(result.candles.map((c) => c.close)).toEqual([191, 192, 193.25]);
		expect(result.candles.map((c) => c.isClosed)).toEqual([true, true, false]);
	});
});
