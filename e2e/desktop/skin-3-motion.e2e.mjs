import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
const animations = () =>
	browser.execute(() => document.getAnimations().filter((a) => a.playState === 'running').length);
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
// Xvfb has no window manager to acknowledge native minimization; native hide
// exercises Chromium's real hidden-document lifecycle on that runner.
if (!(await browser.execute(() => document.hidden))) await browser.hide();
await browser.waitUntil(() => browser.execute(() => document.hidden), {
	timeout: 5000,
	timeoutMsg: 'Minimized window should be hidden'
});
assert.equal(await animations(), 0);
await browser.restore();
await browser.waitUntil(() => browser.execute(() => !document.hidden), {
	timeout: 5000,
	timeoutMsg: 'Restored window should be visible'
});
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
