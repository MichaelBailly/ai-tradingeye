import { switchRegion, setOkxMode } from './okxControl.mjs';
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
	await control({ frame: null, history: null });
	await switchRegion('Europe (EEA)');
	await wait(
		async () =>
			(await page.getAttribute('data-latest-close')) === '53555.75' &&
			(await control()).sockets.join() === 'wseea.okx.com'
	);
	assert.equal((await control()).recentHost, 'eea');
	await control({ frame: frame(row(0, 53666, 20)) });
	await wait(
		async () =>
			(await status()) === 'live' && (await page.getAttribute('data-latest-close')) === '53666'
	);

	await control({ frame: null });
	await setOkxMode('offline', 'us');
	await switchRegion('US/Australia');
	await $('[data-testid="market-error-panel"]').waitForExist();
	assert.equal(await page.getAttribute('data-selected-instrument'), 'OKX:BTC/USDT');
	assert.equal(await page.getAttribute('data-candle-count'), '0');
	assert.equal(await $('[data-testid="pair-unavailable"]').isExisting(), false);
	await wait(async () => (await control()).sockets.length === 0);
	await setOkxMode('online');
	await control({
		history: [row(0, 53777, 5), row(-1, 53700, 10, '1')],
		frame: frame(row(0, 53888, 6))
	});
	await $('button=Retry').click();
	await wait(
		async () =>
			(await status()) === 'live' && (await page.getAttribute('data-latest-close')) === '53888'
	);
	assert.deepEqual((await control()).sockets, ['wsus.okx.com']);
	assert.equal((await control()).recentHost, 'us');

	await control({ frame: null });
	await setOkxMode('delisted', 'eea');
	await switchRegion('Europe (EEA)');
	await $('[data-testid="pair-unavailable"]').waitForExist();
	await wait(async () => (await page.getAttribute('data-latest-close')) === '53666');
	assert.equal(await page.getAttribute('data-latest-volume'), '20');
	assert.equal(await page.getAttribute('data-stale'), 'true');
	assert.equal((await control()).recentHost, 'us');
	await $('button=Change OKX Region').click();
	await control({ history: [row(0, 53444, 18), row(-1, 53010, 9, '1')] });
	await $('button=Global').click();
	await browser.keys('Escape');
	await wait(
		async () =>
			(await page.getAttribute('data-latest-close')) === '53444' &&
			(await control()).sockets.join() === 'ws.okx.com'
	);
	assert.equal((await control()).recentHost, 'openapi');
	await setOkxMode('online');
	await control({ frame: frame(row(0, 53900, 23)) });
	await wait(async () => (await page.getAttribute('data-latest-close')) === '53900');
} finally {
	await control({
		history: [row(0, 53444, 18), row(-1, 53010, 9, '1')],
		frame: null,
		disconnect: true
	});
}
