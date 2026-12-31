import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-stale')) === 'true' &&
		(await page.getAttribute('data-candle-count')) === '7',
	{ timeout: 10000 }
);
assert.equal(await page.getAttribute('data-loaded-instrument'), 'OKX:BTC/USDT');
await fetch(process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/history?mode=', { method: 'POST' });
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('[data-instrument="KRAKEN:BTC/USD"]').click();
await $('button=1D').click();
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD' &&
		(await page.getAttribute('data-loaded-timeframe')) === '1D',
	{ timeout: 10000 }
);
