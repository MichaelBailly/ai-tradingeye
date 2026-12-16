describe('Desktop Drawings restart persistence (fresh native process)', () => {
	it('restores persisted Rectangle, Ray, and Fibonacci Retracement drawings from SQLite after a full desktop app restart', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const drawingCount = Number(await chartPage.getAttribute('data-drawing-count'));
				return inst === 'KRAKEN:BTC/USD' && drawingCount === 3;
			},
			{
				timeout: 20_000,
				timeoutMsg:
					'Expected all 3 BTC/USD drawings created in the previous desktop session to persist across native app restart'
			}
		);
	});
});
