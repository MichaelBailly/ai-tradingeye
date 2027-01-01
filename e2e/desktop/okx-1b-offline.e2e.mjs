import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import { setOkxMode } from './okxControl.mjs';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(
	async () =>
		(await page.getAttribute('data-latest-close')) === '53555.75' &&
		(await page.getAttribute('data-drawing-count')) === '1',
	{ timeout: 15000 }
);
assert.equal(await page.getAttribute('data-stale'), 'true');
assert.equal(await page.getAttribute('data-selected-instrument'), 'OKX:BTC/USDT');
const trigger = $('[data-testid="instrument-switcher-trigger"]');
await trigger.click();
assert.match(await $('[data-testid="catalog-error"]').getText(), /OKX catalog stale/);
await $('button[data-instrument="OKX:BTC/USDT"]').waitForExist();
await browser.keys('Escape');
await setOkxMode('online');
await trigger.click();
await $('[data-testid="catalog-error"]').waitForExist({ reverse: true });
await browser.keys('Escape');
await browser.waitUntil(async () => (await page.getAttribute('data-stale')) === 'false', {
	timeout: 5000
});
await setOkxMode('delisted');
