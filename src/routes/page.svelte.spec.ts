import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Candle, CandlesResponse, Pair, Timeframe } from '#lib/types/market.ts';
import Page from './+page.svelte';

function makeCandles(stepSeconds: number, count = 30): Candle[] {
	const baseTime = 1704067200;
	return Array.from({ length: count }, (_, i) => ({
		openTime: baseTime + i * stepSeconds,
		open: 42000 + i * 100,
		high: 42500 + i * 100,
		low: 41800 + i * 100,
		close: 42300 + i * 100,
		volume: 1000 + i * 10,
		isClosed: i < count - 1
	}));
}

const INITIAL_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 42000,
		high: 43000,
		low: 41500,
		close: 42800,
		volume: 1200,
		isClosed: true
	}
];

const DOGE_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 0.14123,
		high: 0.14891,
		low: 0.13905,
		close: 0.14652,
		volume: 950000,
		isClosed: true
	}
];

const SAMPLE_PAIRS: Pair[] = [
	{
		id: 'XXBTZUSD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wsSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'XETHZUSD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wsSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'DOGEUSD',
		displayName: 'DOGE/USD',
		base: 'DOGE',
		quote: 'USD',
		wsSymbol: 'DOGE/USD',
		priceDecimals: 5,
		volumeDecimals: 8
	}
];

describe('+page.svelte (Pair switching, Timeframes & URL sync)', () => {
	const hosts: HTMLDivElement[] = [];
	const originalUrl = window.location.href;

	afterEach(() => {
		vi.restoreAllMocks();
		window.history.replaceState(window.history.state, '', originalUrl);
		while (hosts.length > 0) {
			hosts.pop()?.remove();
		}
	});

	it('syncs canonical pair & tf to URL on mount and switches Timeframes via toolbar click and keyboard 1-5', async () => {
		window.history.replaceState(window.history.state, '', '/');

		const requestedUrls: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			requestedUrls.push(urlStr);
			const parsed = new URL(urlStr, window.location.origin);
			const tf = (parsed.searchParams.get('tf') ?? '1D') as Timeframe;
			const step = tf === '1H' ? 3600 : tf === '4H' ? 14400 : tf === '1W' ? 604800 : 86400;

			return Promise.resolve(
				new Response(
					JSON.stringify({
						pair: 'BTC/USD',
						timeframe: tf,
						candles: makeCandles(step),
						stale: false
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400),
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		// URL synced on mount
		await expect
			.poll(() => new URLSearchParams(window.location.search).get('pair'))
			.toBe('BTC-USD');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('1D');

		// Click 4H button
		await page.getByTestId('timeframe-btn-4H').click();
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('4H');
		await expect
			.element(page.getByTestId('timeframe-btn-4H'))
			.toHaveAttribute('aria-pressed', 'true');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('4H');
		expect(new URLSearchParams(window.location.search).get('pair')).toBe('BTC-USD');
		expect(requestedUrls[0]).toContain('/api/candles?pair=BTC-USD&tf=4H');

		// Press '5' to switch to 1M
		await userEvent.keyboard('5');
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('1M');
		await expect
			.element(page.getByTestId('timeframe-btn-1M'))
			.toHaveAttribute('aria-pressed', 'true');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('1M');
		expect(new URLSearchParams(window.location.search).get('pair')).toBe('BTC-USD');
		expect(requestedUrls[1]).toContain('/api/candles?pair=BTC-USD&tf=1M');
	});

	it('searches a Pair, selects via keyboard, reloads Candles with priceDecimals, and keeps pair & tf URL params in sync', async () => {
		for (const dock of document.querySelectorAll('devframes-dock-embedded')) {
			dock.remove();
		}

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const candlesPayload: CandlesResponse = {
			pair: 'DOGE/USD',
			timeframe: '1D',
			candles: DOGE_CANDLES,
			stale: false
		};

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(JSON.stringify(candlesPayload), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
		);

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: INITIAL_CANDLES,
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('BTC/USD');

		// Open switcher via '/' keyboard shortcut
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await expect.element(searchInput).toBeVisible();

		// Search for DOGE and select via Enter
		await userEvent.fill(searchInput, 'doge');
		await userEvent.keyboard('{Enter}');

		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('DOGE/USD');

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const firstCallArg = fetchSpy.mock.calls[0]?.[0];
		const rawUrl =
			typeof firstCallArg === 'string'
				? firstCallArg
				: firstCallArg instanceof URL
					? firstCallArg.toString()
					: (firstCallArg?.url ?? '');
		const requestedUrl = new URL(rawUrl, window.location.origin);
		expect(requestedUrl.pathname).toBe('/api/candles');
		expect(requestedUrl.searchParams.get('pair')).toBe('DOGE-USD');
		expect(requestedUrl.searchParams.get('tf')).toBe('1D');

		// Verify chart container received updated pair and priceDecimals
		const chartContainer = host.querySelector('.chart-container');
		expect(chartContainer?.getAttribute('data-pair')).toBe('DOGE/USD');
		expect(chartContainer?.getAttribute('data-price-decimals')).toBe('5');

		// Verify URL query string updated to pair=DOGE-USD while preserving tf=1D
		const currentUrl = new URL(window.location.href);
		expect(currentUrl.searchParams.get('pair')).toBe('DOGE-USD');
		expect(currentUrl.searchParams.get('tf')).toBe('1D');
	});
});
