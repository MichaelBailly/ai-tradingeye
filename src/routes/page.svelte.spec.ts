import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Candle, Timeframe } from '#lib/types/market.ts';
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

describe('+page.svelte (Timeframe switching & URL sync)', () => {
	const originalUrl = window.location.href;

	afterEach(() => {
		vi.restoreAllMocks();
		window.history.replaceState(window.history.state, '', originalUrl);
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

		try {
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400),
						stale: false,
						error: null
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
			expect(requestedUrls[1]).toContain('/api/candles?pair=BTC-USD&tf=1M');
		} finally {
			host.remove();
		}
	});
});
