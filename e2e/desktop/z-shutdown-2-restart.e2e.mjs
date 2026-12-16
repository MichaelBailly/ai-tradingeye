import assert from 'node:assert/strict';

describe('Desktop guarded close restart persistence (fresh native process)', () => {
	it('restores drained preferences across a fresh desktop process restart', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-candle-count')) > 0,
			{
				timeout: 20_000,
				timeoutMsg: 'Expected chart candles to load after restart'
			}
		);

		const utcBtn = await $('[data-testid="tz-utc"]');
		assert.equal(await utcBtn.getAttribute('aria-pressed'), 'true');
	});
});
