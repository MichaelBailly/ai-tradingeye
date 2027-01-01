import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

const control = process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/history';
const page = $('[data-testid="desktop-chart-page"]');
await page.waitForExist({ timeout: 20000 });
await browser.waitUntil(async () => (await page.getAttribute('data-candle-count')) === '8', {
	timeout: 10000
});
const { cursors } = await (await fetch(control + '?mode=offline', { method: 'POST' })).json();
assert.deepEqual(
	cursors
		.filter(({ after }) => after === 1704067200000)
		.map(({ host }) => host)
		.sort(),
	['eea', 'openapi']
);
assert.equal(await page.getAttribute('data-latest-close'), '53123.25');
