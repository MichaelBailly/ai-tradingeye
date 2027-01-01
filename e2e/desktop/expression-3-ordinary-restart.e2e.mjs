import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

console.log(
	'restores the ordinary Instrument selection cleanly after returning from an expression'
);
{
	const page = $('[data-testid="desktop-chart-page"]');
	await page.waitForExist({ timeout: 20_000 });

	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:ETH/USD' &&
			(await page.getAttribute('data-loaded-timeframe')) === '1D' &&
			Number(await page.getAttribute('data-latest-volume')) > 0,
		{
			timeout: 20_000,
			timeoutMsg: 'Expected ordinary KRAKEN:ETH/USD (1D) selection to restore after restart'
		}
	);
	assert.equal(await $('[data-testid="active-instrument"]').getText(), 'KRAKEN:ETH/USD');

	// Return to default KRAKEN:BTC/USD 1D so subsequent desktop E2E specs start cleanly
	await $('[data-testid="instrument-switcher-trigger"]').click();
	const btcOption = $('[data-instrument="KRAKEN:BTC/USD"]');
	await btcOption.waitForDisplayed({ timeout: 15_000 });
	await btcOption.click();
	await browser.waitUntil(
		async () =>
			(await page.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD' &&
			(await page.getAttribute('data-loaded-timeframe')) === '1D',
		{
			timeout: 15_000,
			timeoutMsg: 'Expected reset to KRAKEN:BTC/USD (1D)'
		}
	);
}
