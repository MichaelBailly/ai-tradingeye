import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
const animations = () =>
	browser.execute(
		() =>
			document
				.getAnimations()
				.filter((a) => a.playState === 'running' && !(a instanceof CSSTransition)).length
	);
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
await $('[aria-label="Night Drive"]').click();
await $('[aria-label="Animate effects"]').click();
await $('button=Done').click();
await browser.waitUntil(async () => (await animations()) > 0, {
	timeout: 15000,
	timeoutMsg: 'Decorative motion should run when enabled'
});
await browser.minimize();
await browser.pause(200);
// Xvfb has no window manager to acknowledge native minimization.
await browser.hide();
await browser.waitUntil(async () => (await animations()) === 0, {
	timeout: 5000,
	timeoutMsg: 'Hidden window should cancel motion'
});
assert.equal(await animations(), 0);
await browser.restore();
await browser.pause(200);

assert.equal(
	await animations(),
	0,
	'Restore starts a fresh schedule without replaying missed beats'
);
for (let i = 0; i < 4; i++) {
	await $('[data-testid="chart-settings-btn"]').click();
	await $('button=App Skin').click();
	await $('[aria-label="Night Drive"]').click();
	assert.equal(await animations(), 0);
	await $('[aria-label="Night Drive"]').click();
	await $('button=Done').click();
}
await browser.waitUntil(async () => (await animations()) > 0, {
	timeout: 15000,
	timeoutMsg: 'A single schedule resumes after repeated toggles'
});
assert.equal(await animations(), 1);
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
await $('[aria-label="Animate effects"]').click();
await $('button=Done').click();
assert.equal(await animations(), 0);
const background = await browser.execute(
	() =>
		getComputedStyle(document.querySelector('[data-testid="desktop-chart-page"]')).backgroundColor
);
assert.equal(background, 'rgb(3, 4, 11)');
await browser.pause(13000);
assert.equal(await animations(), 0, 'Paused motion stays stopped across a complete circuit period');
// Leave the shared harness preference store ready for unrelated scenarios.
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
await $('[aria-label="Night Drive"]').click();
await $('button=Done').click();
// The next startup scenario expects the harness's default market selection.
await $('button=1D').click();
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('button*=BTC/USD').click();
await browser.waitUntil(
	async () =>
		(await $('[data-testid="desktop-chart-page"]').getAttribute('data-loaded-instrument')) ===
			'KRAKEN:BTC/USD' &&
		(await $('[data-testid="desktop-chart-page"]').getAttribute('data-loaded-timeframe')) === '1D',
	{ timeout: 15000, timeoutMsg: 'Restore default market selection after skin scenarios' }
);
