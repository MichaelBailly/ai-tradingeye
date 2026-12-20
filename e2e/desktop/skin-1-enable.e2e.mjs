import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const prefsPath = join(process.env.TRADINGEYE_E2E_CONFIG_DIR, 'preferences.json');
const read = () =>
	existsSync(prefsPath) ? JSON.parse(readFileSync(prefsPath, 'utf8')).preferences : {};
const baselinePath = join(process.env.TRADINGEYE_E2E_CONFIG_DIR, 'skin-baseline.json');

// A legacy store without an explicit animation choice follows reduced motion.
await browser.emulateReducedMotion(true);
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
assert.equal(await browser.execute((el) => el.checked, $('[aria-label="Animate effects"]')), false);
await browser.emulateReducedMotion(false);
await browser.waitUntil(
	() => browser.execute((el) => el.checked, $('[aria-label="Animate effects"]')),
	{ timeout: 5000, timeoutMsg: 'Initial motion choice should follow system preference' }
);
assert.equal(await browser.execute((el) => el.checked, $('[aria-label="Animate effects"]')), true);
await $('button=Done').click();
// Edit distinctive retained appearances through the real Settings Dialogs.
await $('[data-testid="chart-settings-btn"]').click();
const background = $('[aria-label="Background color"]');
await browser.execute((el) => {
	el.value = '#122334';
	el.dispatchEvent(new Event('input', { bubbles: true }));
}, background);
await $('button=Done').click();
await $('button*=Indicators').click();
const rsiToggle = $('[aria-label="RSI"]');
if (!(await browser.execute((el) => el.checked, rsiToggle))) await rsiToggle.click();
await browser.keys('Escape');
await $('[aria-label="RSI Settings"]').click();
await $('[id="rsi-length"]').setValue('3');
await $('button=Style').click();
await browser.execute((el) => {
	el.value = '#aabbcc';
	el.dispatchEvent(new Event('input', { bubbles: true }));
}, $('[aria-label="Normal RSI line color"]'));
await $('button=Done').click();
await browser.waitUntil(
	() =>
		read().chartAppearance?.background.solidColor === '#122334' &&
		read().indicatorPreferences.rsi.appearance.line.color === '#aabbcc',
	{ timeout: 10000, timeoutMsg: 'Custom appearances should persist' }
);
writeFileSync(baselinePath, JSON.stringify(read()));
const baseline = read();
const canvas = $('canvas.chart-canvas');
const backgroundPixel = (el) => Array.from(el.getContext('2d').getImageData(2, 2, 1, 1).data);
const normalPixels = await browser.execute(backgroundPixel, canvas);
const shellColor = await browser.execute(
	() =>
		getComputedStyle(document.querySelector('[data-testid="desktop-chart-page"]')).backgroundColor
);
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
const skin = $('[aria-label="Night Drive"]');
assert.equal(await browser.execute((el) => el.checked, skin), false);
for (let i = 0; i < 3; i++) {
	await skin.click();
	await $('button=Canvas').click();
	assert.equal(await background.isEnabled(), false);
	assert.equal(await $('button=Reset defaults').isEnabled(), false);
	assert.equal(await $('p*=Turn off Night Drive').isDisplayed(), true);
	await $('button=App Skin').click();
	await skin.click();
	await $('button=Canvas').click();
	assert.equal(await background.isEnabled(), true);
	assert.equal(await browser.execute((el) => el.value, background), '#122334');
	await $('button=App Skin').click();
}
await skin.click();
await $('[aria-label="Animate effects"]').click();
await $('button=Done').click();
assert.notDeepEqual(await browser.execute(backgroundPixel, canvas), normalPixels);
assert.notEqual(
	await browser.execute(
		() =>
			getComputedStyle(document.querySelector('[data-testid="desktop-chart-page"]')).backgroundColor
	),
	shellColor
);
await $('[aria-label="RSI Settings"]').click();
assert.equal(await $('[id="rsi-length"]').isEnabled(), true);
await $('[id="rsi-lower"]').setValue('25');
await $('[id="rsi-upper"]').setValue('75');
await $('button=Style').click();
assert.equal(await $('[aria-label="Normal RSI line color"]').isEnabled(), false);
assert.equal(await $('button=Reset defaults').isEnabled(), false);
await $('button=Done').click();
// Skin follows Instrument and Timeframe changes without changing Indicator Visibility.
await $('button=4H').click();
await $('[data-testid="instrument-switcher-trigger"]').click();
await $('button*=ETH/USD').click();
assert.equal(await $('[aria-label="RSI Settings"]').isEnabled(), true);
assert.equal(await $('[aria-label="Rectangle tool (Alt+R)"]').isEnabled(), true);
await browser.waitUntil(
	() =>
		read().appSkin?.nightDrive === true &&
		read().appSkin?.animateEffects === false &&
		read().indicatorPreferences.rsi.thresholds.lower === 25,
	{ timeout: 10000, timeoutMsg: 'Night Drive choices should persist' }
);
assert.deepEqual(read().chartAppearance, baseline.chartAppearance);
assert.deepEqual(
	read().indicatorPreferences.rsi.appearance,
	baseline.indicatorPreferences.rsi.appearance
);
