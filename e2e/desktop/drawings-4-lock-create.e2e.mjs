import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

console.log('locks a Drawing and enables Lock All Drawings before restart');
const chart = await $('[data-testid="desktop-chart-page"]');
await chart.waitForExist({ timeout: 20000 });
await $('[data-testid="tool-rectangle"]').click();
const canvas = await $('[data-testid="candlestick-canvas"]');
await browser
	.action('pointer', { parameters: { pointerType: 'mouse' } })
	.move({ origin: canvas, x: -180, y: -80 })
	.down()
	.move({ origin: canvas, x: -100, y: -10, duration: 80 })
	.up()
	.perform();
await browser
	.action('pointer', { parameters: { pointerType: 'mouse' } })
	.move({ origin: canvas, x: -180, y: -45 })
	.down()
	.up()
	.perform();
await $('[aria-label="Lock Drawing"]').click();
assert.equal(await $('[data-testid="toolbar-delete-btn"]').isEnabled(), false);
await $('[aria-label="Lock All Drawings"]').click();
assert.equal(await $('[aria-label="Lock All Drawings"]').getAttribute('aria-pressed'), 'true');
assert.equal(await $('[aria-label="Unlock Drawing"]').isEnabled(), false);
