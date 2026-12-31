import { switchRegion } from './okxControl.mjs';
import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

const control = process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/history';
const state = async () => (await fetch(control)).json();
const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await fetch(control + '?mode=hold', { method: 'POST' });
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('[data-instrument="OKX:BTC/USDT"]').click();
await $('button=1H').click();
await browser.waitUntil(async () => (await state()).held === 1, { timeout: 10000 });
assert.equal(await page.getAttribute('data-candle-count'), '7');
await $('button=4H').click();
await browser.waitUntil(async () => (await state()).cancelled === 1, { timeout: 10000 });
await $('button=1H').click();
await browser.waitUntil(async () => (await state()).held === 2, { timeout: 10000 });
assert.equal(await page.getAttribute('data-candle-count'), '7');
await switchRegion('Europe (EEA)');
await browser.waitUntil(async () => (await state()).held === 3, { timeout: 10000 });
assert.equal(await page.getAttribute('data-latest-close'), '53555.75');
assert.equal(await page.getAttribute('data-candle-count'), '7');
await switchRegion('Global');
await browser.waitUntil(async () => (await state()).held === 4 && (await state()).cancelled === 3, {
	timeout: 10000
});
assert.equal(await page.getAttribute('data-latest-close'), '53123.25');
assert.equal(await page.getAttribute('data-candle-count'), '7');
await fetch(control + '?mode=resume', { method: 'POST' });
