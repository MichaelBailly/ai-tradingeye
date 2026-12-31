import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(async () => Number(await page.getAttribute('data-candle-count')) > 0, {
	timeout: 10000
});
assert.equal(await page.getAttribute('data-latest-close'), '53900');
assert.equal(await page.getAttribute('data-latest-volume'), '23');
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('[data-instrument="KRAKEN:BTC/USD"]').click();
await $('button=1D').click();
const url = process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/live';
await browser.waitUntil(async () => (await (await fetch(url)).json()).subscriptions.length === 0, {
	timeout: 10000
});
await fetch(url, { method: 'POST', body: JSON.stringify({ history: null }) });
