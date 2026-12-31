import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

async function control(body) {
	const res = await fetch(
		process.env.TRADINGEYE_E2E_CONTROL_URL + '/okx/live',
		body ? { method: 'POST', body: JSON.stringify(body) } : {}
	);
	assert.equal(res.status, 200);
	return res.json();
}
const page = $('[data-testid="desktop-chart-page"]');
const status = () => $('[data-testid="connection-status"]').getAttribute('data-status');
const wait = (check) => browser.waitUntil(check, { timeout: 10000 });
const hour = 3600000;
const start = Math.floor(Date.now() / hour) * hour;
const row = (offset, close, volume, confirm = '0') => [
	String(start + offset * hour),
	'53000',
	'54000',
	'52000',
	String(close),
	String(volume),
	'750000',
	'750000',
	confirm
];
const arg = { channel: 'candle1H', instId: 'BTC-USDT' };
const frame = (...data) => ({ arg, data });
try {
	await control({ history: [row(0, 53100, 10), row(-1, 53010, 9, '1')] });
	await page.waitForExist({ timeout: 20000 });
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-instrument="OKX:BTC/USDT"]').click();
	await $('button=1H').click();
	await wait(async () => (await control()).subscriptions.some((s) => s?.channel === arg.channel));
	const before = await control();
	assert.deepEqual(before.subscriptions, [arg]);
	await control({ frame: frame(row(0, 53222.25, 12.25)) });
	await wait(
		async () =>
			(await status()) === 'live' && (await page.getAttribute('data-latest-close')) === '53222.25'
	);
	assert.equal(await page.getAttribute('data-latest-volume'), '12.25');
	assert.match(await $('.chart-container').getAttribute('data-countdown'), /^\d\d:\d\d$/);
	await control({
		disconnect: true,
		history: [row(0, 53333, 15), row(-1, 53010, 9, '1')],
		frame: frame(row(0, 53222.25, 12.25))
	});
	await wait(async () => (await status()) === 'reconnecting');
	await wait(
		async () =>
			(await status()) === 'live' && (await page.getAttribute('data-latest-close')) === '53333'
	);
	assert.ok((await control()).requests > before.requests);
	await control({ history: [row(0, 53444, 18), row(-1, 53010, 9, '1')] });
	await browser.execute(() => document.dispatchEvent(new Event('resume')));
	await wait(
		async () =>
			(await status()) === 'live' && (await page.getAttribute('data-latest-close')) === '53444'
	);
	await $('[data-testid="instrument-switcher-trigger"]').click();
	await $('[data-instrument="KRAKEN:BTC/USD"]').click();
	await $('button=1D').click();
	await wait(async () => (await control()).subscriptions.length === 0);
} finally {
	await control({ history: null, frame: null, disconnect: true });
}
