import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

console.log('restores both lock layers after a real Electron restart');
await $('[data-testid="desktop-chart-page"]').waitForExist({ timeout: 20000 });
assert.equal(await $('[aria-label="Lock All Drawings"]').getAttribute('aria-pressed'), 'true');
const canvas = await $('[data-testid="candlestick-canvas"]');
await browser
	.action('pointer', { parameters: { pointerType: 'mouse' } })
	.move({ origin: canvas, x: -180, y: -45 })
	.down()
	.up()
	.perform();
assert.equal(await $('[data-testid="toolbar-delete-btn"]').isEnabled(), false);
await $('[aria-label="Lock All Drawings"]').click();
assert.equal(await $('[aria-label="Unlock Drawing"]').isEnabled(), true);
await browser.keys('Delete');
await browser.keys('Backspace');
assert.equal(await $('[data-testid="toolbar-delete-btn"]').isEnabled(), false);
await $('[data-testid="toolbar-settings-btn"]').click();
assert.equal(await $('button=Reset defaults').isEnabled(), false);
await $('[data-testid="rectangle-settings-modal"] button[aria-label="Unlock Drawing"]').click();
assert.equal(await $('button=Reset defaults').isEnabled(), true);
await $('[data-testid="settings-close-btn"]').click();
