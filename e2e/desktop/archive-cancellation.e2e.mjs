import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';

console.log('cancels a job through real Electron IPC and rejects a cancelled job started late');
{
	await $('[data-testid="desktop-chart-page"]').waitForExist({ timeout: 20_000 });
	const result = await browser.execute(async () => {
		const jobId = 'native-cancelled-before-start';
		try {
			await window.desktop.invoke('cancel_history', { jobId });
			await window.desktop.invoke('backfill_history', {
				jobId,
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D'
			});
			return { rejected: false };
		} catch (error) {
			return { rejected: true, message: String(error.message) };
		}
	});
	assert.equal(result.rejected, true);
	assert.match(result.message, /Cancelled archive job/);
}
