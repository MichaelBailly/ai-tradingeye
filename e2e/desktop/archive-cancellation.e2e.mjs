import assert from 'node:assert/strict';

describe('Desktop archive job ownership', () => {
	it('cancels a job through real Rust IPC and rejects a cancelled job started late', async () => {
		await $('[data-testid="desktop-chart-page"]').waitForExist({ timeout: 20_000 });
		const result = await browser.executeAsync(async (done) => {
			const jobId = 'native-cancelled-before-start';
			try {
				await window.__TAURI__.core.invoke('cancel_history', { jobId });
				await window.__TAURI__.core.invoke('backfill_history', {
					jobId,
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D'
				});
				done({ rejected: false });
			} catch (error) {
				done({ rejected: true, message: String(error.message) });
			}
		});
		assert.equal(result.rejected, true);
		assert.match(result.message, /Cancelled archive job/);
	});
});
