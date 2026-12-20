import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const config = process.env.TRADINGEYE_E2E_CONFIG_DIR;
const baseline = JSON.parse(readFileSync(join(config, 'skin-baseline.json'), 'utf8'));
const read = () => JSON.parse(readFileSync(join(config, 'preferences.json'), 'utf8')).preferences;
await browser.emulateReducedMotion(false);
await $('[data-testid="chart-settings-btn"]').click();
await $('button=App Skin').click();
assert.equal(await browser.execute((el) => el.checked, $('[aria-label="Night Drive"]')), true);
assert.equal(await browser.execute((el) => el.checked, $('[aria-label="Animate effects"]')), false);
await $('[aria-label="Night Drive"]').click();
await $('button=Canvas').click();
assert.equal(await $('[aria-label="Background color"]').isEnabled(), true);
assert.equal(
	await browser.execute((el) => el.value, $('[aria-label="Background color"]')),
	'#122334'
);
await $('button=Done').click();
await $('[aria-label="RSI Settings"]').click();
await $('button=Style').click();
assert.equal(await $('[aria-label="Normal RSI line color"]').isEnabled(), true);
assert.equal(
	await browser.execute((el) => el.value, $('[aria-label="Normal RSI line color"]')),
	'#aabbcc'
);
await $('button=Done').click();
await browser.waitUntil(() => !read().appSkin.nightDrive, {
	timeout: 10000,
	timeoutMsg: 'Disabling skin should persist'
});
assert.deepEqual(read().chartAppearance, baseline.chartAppearance);
assert.deepEqual(
	read().indicatorPreferences.rsi.appearance,
	baseline.indicatorPreferences.rsi.appearance
);
assert.deepEqual(read().drawingDefaults, baseline.drawingDefaults);
assert.equal(read().indicatorPreferences.rsi.thresholds.lower, 25);
assert.equal(read().indicatorPreferences.rsi.thresholds.upper, 75);
assert.equal(read().appSkin.animateEffects, false);
