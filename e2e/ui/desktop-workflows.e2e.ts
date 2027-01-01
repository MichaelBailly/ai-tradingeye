import { expect, test, type Page } from '@playwright/test';
import { installMockDesktopIpc } from './mockDesktopIpc.ts';

async function drawOnCanvas(
	page: Page,
	fromXRatio: number,
	fromYRatio: number,
	toXRatio: number,
	toYRatio: number
): Promise<void> {
	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing candlestick canvas bounding box');
	await page.mouse.move(box.x + box.width * fromXRatio, box.y + box.height * fromYRatio);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * toXRatio, box.y + box.height * toYRatio, { steps: 5 });
	await page.mouse.up();
}

test('gates chart behind initial Settings load and recovers from storage_failure on Retry', async ({
	page
}) => {
	await installMockDesktopIpc(page, { startupMode: 'storage_failure_then_ready' });
	await page.goto('/');

	const shell = page.getByTestId('desktop-boot-error');
	await expect(shell).toBeVisible();
	await expect(page.getByTestId('desktop-boot-error-code')).toHaveText('storage_failure');
	await expect(page.getByTestId('desktop-chart-page')).toHaveCount(0);

	await page.getByRole('button', { name: 'Retry' }).click();
	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toBeVisible();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '1D');
});

test('browses multi-asset instruments, streams acknowledged IPC live Forming Candles (1H + 1M rollup), suppresses countdown on market_closed, and never contacts providers directly', async ({
	page
}) => {
	const directUpstreamCalls: string[] = [];
	const recordDirect = (url: string) => {
		const host = new URL(url).hostname;
		if (/(^|\.)kraken\.com$/.test(host) || /(^|\.)alpaca\.markets$/.test(host)) {
			directUpstreamCalls.push(url);
		}
	};
	page.on('request', (req) => recordDirect(req.url()));
	page.on('websocket', (ws) => recordDirect(ws.url()));

	await installMockDesktopIpc(page, { alpacaConfigured: true, alpacaFeed: 'delayed_sip' });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const chartContainer = page.locator('.chart-container');
	const statusBadge = page.getByTestId('connection-status');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(statusBadge).toHaveAttribute('data-status', 'live');

	// Switch to 1H via keyboard shortcut "1" and stream a live Forming Candle update
	await page.keyboard.press('1');
	await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '1H');

	const ts = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getTimestamps: () => {
						currentHourOpenSec: number;
						currentDayOpenSec: number;
						currentMonthOpenSec: number;
					};
				};
			}
		).__MOCK_DESKTOP__.getTimestamps()
	);

	await page.evaluate((openTime) => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: { pushLiveFrame: (seq: number, records: unknown[]) => void };
			}
		).__MOCK_DESKTOP__.pushLiveFrame(2, [
			{
				kind: 'ohlc',
				update: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1H',
					volumeMode: 'total',
					openTime,
					open: 42900,
					high: 43500,
					low: 42800,
					close: 43421.5,
					volume: 44.2
				}
			}
		]);
	}, ts.currentHourOpenSec);

	await expect(chartContainer).toHaveAttribute('data-last-price', '43,421.5');
	await expect(chartContainer).toHaveAttribute('data-countdown', /^\d{2}:\d{2}$/);

	// Switch to 1M and verify daily-to-monthly live rollup via IPC Channel
	await page.getByTestId('timeframe-btn-1M').click();
	await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '1M');

	await page.evaluate((openTime) => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: { pushLiveFrame: (seq: number, records: unknown[]) => void };
			}
		).__MOCK_DESKTOP__.pushLiveFrame(2, [
			{
				kind: 'ohlc',
				update: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime,
					open: 43000,
					high: 46500,
					low: 42900,
					close: 46250.5,
					volume: 110
				}
			}
		]);
	}, ts.currentDayOpenSec);

	await expect(chartContainer).toHaveAttribute('data-last-price', '46,250.5');

	// Verify ack_live acknowledged sequence 2
	const liveState = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getLiveState: () => { subscriptions: Array<{ ackedSequences: number[] }> };
				};
			}
		).__MOCK_DESKTOP__.getLiveState()
	);
	expect(liveState.subscriptions.at(-1)?.ackedSequences).toContain(2);

	// Filter All/Crypto/US Stocks, search by company name ("Apple") and dotted Ticker ("BRK.B")
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('market-tab-us_equity').click();
	const searchInput = page.getByTestId('instrument-search-input');
	await searchInput.fill('BRK.B');
	await expect(page.getByTestId('instrument-option')).toHaveCount(1);
	await expect(page.getByTestId('instrument-option').first()).toHaveAttribute(
		'data-instrument',
		'NYSE:BRK.B'
	);

	await searchInput.fill('Apple');
	await page.locator('[data-testid="instrument-option"][data-instrument="NASDAQ:AAPL"]').click();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');
	await expect(statusBadge).toHaveAttribute('data-status', 'delayed');
	await expect(statusBadge).toContainText('Delayed 15m');

	// Market Closed suppresses countdown
	await page.evaluate(() => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: { pushLiveFrame: (seq: number, records: unknown[]) => void };
			}
		).__MOCK_DESKTOP__.pushLiveFrame(2, [{ kind: 'status', status: 'market_closed' }]);
	});
	await expect(statusBadge).toHaveAttribute('data-status', 'market_closed');
	await expect(chartContainer).toHaveAttribute('data-countdown', '');

	expect(directUpstreamCalls).toEqual([]);
});

test('repairs history on online recovery without refreshing on visibilitychange alone and recovers from stale fallback on Retry', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const statusBadge = page.getByTestId('connection-status');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(statusBadge).toHaveAttribute('data-status', 'live');

	const beforeVis = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getLiveState: () => { loadCandlesCalls: number; subscriptions: unknown[] };
				};
			}
		).__MOCK_DESKTOP__.getLiveState()
	);

	// visibilitychange alone must NOT trigger a history refresh
	await page.evaluate(() => {
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await page.waitForTimeout(150);
	const afterVis = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getLiveState: () => { loadCandlesCalls: number; subscriptions: unknown[] };
				};
			}
		).__MOCK_DESKTOP__.getLiveState()
	);
	expect(afterVis.loadCandlesCalls).toBe(beforeVis.loadCandlesCalls);

	// online event triggers history repair with updated close and fresh live token
	await page.evaluate(() => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					setNextCandlesResult: (p: { closeOverride?: number; stale?: boolean }) => void;
				};
			}
		).__MOCK_DESKTOP__.setNextCandlesResult({ closeOverride: 49123.5, stale: false });
		window.dispatchEvent(new Event('online'));
	});
	await expect(chartPage).toHaveAttribute('data-latest-close', '49123.5');
	await expect(statusBadge).toHaveAttribute('data-status', 'live');

	// Stale recovery refuses live resume and exposes Retry button
	await page.evaluate(() => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					setNextCandlesResult: (p: { closeOverride?: number; stale?: boolean }) => void;
				};
			}
		).__MOCK_DESKTOP__.setNextCandlesResult({ closeOverride: 49123.5, stale: true });
		document.dispatchEvent(new Event('resume'));
	});
	await expect(page.getByTestId('market-stale-retry')).toBeVisible();

	await page.evaluate(() => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					setNextCandlesResult: (p: { closeOverride?: number; stale?: boolean }) => void;
				};
			}
		).__MOCK_DESKTOP__.setNextCandlesResult({ closeOverride: 49500, stale: false });
	});
	await page.getByTestId('market-stale-retry').click();
	await expect(page.getByTestId('market-stale-retry')).toHaveCount(0);
	await expect(chartPage).toHaveAttribute('data-latest-close', '49500');
});

test('persists preferences, Indicators, Drawings, and Drawing Templates across reload with Instrument isolation', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Enable RSI + Bollinger Bands, toggle UTC timezone and Log price scale
	await page.getByRole('button', { name: 'Indicators' }).click();
	await page.getByRole('checkbox', { name: 'RSI' }).click();
	await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
	await page.getByRole('button', { name: 'Indicators' }).click();
	await page.getByTestId('tz-utc').click();
	await page.getByTestId('toggle-log').click();

	// Create a Rectangle and a Ray on BTC/USD
	await page.getByTestId('tool-rectangle').click();
	await drawOnCanvas(page, 0.25, 0.3, 0.55, 0.55);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	await page.getByTestId('tool-ray').click();
	await drawOnCanvas(page, 0.3, 0.65, 0.65, 0.45);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '2');

	// Select Rectangle via its top border, open settings, save a Drawing Template
	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing candlestick canvas');
	await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
	await page.getByTestId('toolbar-settings-btn').click();
	const modal = page.getByTestId('rectangle-settings-modal');
	await expect(modal).toBeVisible();
	await modal.getByLabel('Drawing Template name').fill('Desktop Supply');
	await modal.getByRole('button', { name: 'Save as template' }).click();
	await expect(modal.getByText('Drawing Template “Desktop Supply” saved.')).toBeVisible();
	await page.keyboard.press('Escape');

	// Wait briefly for debounced preference save, then reload the static SPA
	await page.waitForTimeout(350);
	await page.reload();

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '2');
	await expect(page.getByTestId('tz-utc')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('toggle-log')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('rsi-readout')).toBeVisible();
	await expect(page.getByTestId('bollinger-readout')).toBeVisible();

	// Switch to ETH/USD -> BTC drawings are isolated
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.locator('[data-testid="instrument-option"][data-instrument="KRAKEN:ETH/USD"]').click();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');
});

test('configures Alpaca provider without leaking secrets, clears credentials while retaining cached Candles, and handles guarded close', async ({
	page
}) => {
	await installMockDesktopIpc(page, {
		alpacaConfigured: false,
		initialPrepareShutdownMode: 'timeout_then_ready'
	});
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Configure Alpaca via Settings -> Data Providers: rejected key error must not leak secrets
	await page.getByTestId('settings-btn').click();
	await expect(page.getByTestId('settings-modal')).toBeVisible();
	await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
	await page.getByTestId('alpaca-key-id-input').fill('PK_BAD_KEY');
	await page.getByTestId('alpaca-secret-key-input').fill('TOP_SECRET_VALUE');
	await page.getByTestId('provider-save-btn').click();

	const feedback = page.getByTestId('provider-settings-feedback');
	await expect(feedback).toHaveAttribute('data-feedback-kind', 'error');
	await expect(feedback).not.toContainText('PK_BAD_KEY');
	await expect(feedback).not.toContainText('TOP_SECRET_VALUE');

	// Save valid credentials with delayed_sip
	await page.getByTestId('alpaca-key-id-input').fill('PK_VALID');
	await page.getByTestId('alpaca-secret-key-input').fill('SK_VALID');
	await page.getByTestId('alpaca-feed-delayed_sip').click();
	await page.getByTestId('provider-save-btn').click();
	await expect(feedback).toHaveAttribute('data-feedback-kind', 'success');
	await page.keyboard.press('Escape');

	// Switch to NASDAQ:AAPL, then clear credentials -> retains cached Candles & shows Configure Alpaca banner
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('market-tab-us_equity').click();
	await page.locator('[data-testid="instrument-option"][data-instrument="NASDAQ:AAPL"]').click();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');

	await page.getByTestId('settings-btn').click();
	await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
	await page.getByTestId('provider-clear-btn').click();
	await page.getByTestId('provider-clear-confirm-btn').click();
	await page.keyboard.press('Escape');

	await expect(page.getByTestId('alpaca-unconfigured-banner')).toBeVisible();
	await expect(page.getByTestId('configure-alpaca-to-continue-btn')).toBeVisible();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');

	// Trigger OS window close -> blocked by timeout showing Retry / Cancel Close / Quit Anyway
	await page.evaluate(() => {
		(
			window as unknown as { __MOCK_DESKTOP__: { triggerWindowClose: () => void } }
		).__MOCK_DESKTOP__.triggerWindowClose();
	});

	const closeDialog = page.getByTestId('close-guard-dialog');
	await expect(closeDialog).toBeVisible();
	await expect(closeDialog).toHaveAttribute('data-shutdown-phase', 'blocked');
	await expect(closeDialog).toHaveAttribute('data-shutdown-reason', 'timeout');
	await expect(page.getByTestId('close-guard-retry')).toBeVisible();
	await expect(page.getByTestId('close-guard-cancel')).toBeVisible();
	await expect(page.getByTestId('close-guard-quit-anyway')).toBeVisible();

	// Cancel Close keeps window open and interactive
	await page.getByTestId('close-guard-cancel').click();
	await expect(closeDialog).toHaveCount(0);

	// Trigger close again -> prepare_shutdown returns ready -> window destroys cleanly
	await page.evaluate(() => {
		(
			window as unknown as { __MOCK_DESKTOP__: { triggerWindowClose: () => void } }
		).__MOCK_DESKTOP__.triggerWindowClose();
	});
	await expect
		.poll(async () =>
			page.evaluate(() =>
				(
					window as unknown as { __MOCK_DESKTOP__: { isWindowDestroyed: () => boolean } }
				).__MOCK_DESKTOP__.isWindowDestroyed()
			)
		)
		.toBe(true);
});

test('all six Settings Dialogs leave the chart undimmed while retaining modal controls', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	async function checkDialog() {
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		const overlay = dialog.locator('..');
		await expect(overlay).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(overlay).toHaveCSS('background-image', 'none');
		await expect(overlay).toHaveCSS('backdrop-filter', 'none');
		await expect(overlay).toHaveCSS('filter', 'none');
		await expect(dialog).toHaveAttribute('aria-modal', 'true');
		const done = dialog.getByRole('button', { name: 'Done', exact: true });
		await done.focus();
		await page.keyboard.press('Tab');
		expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
		await page.keyboard.press('Shift+Tab');
		await expect(done).toBeFocused();
		await page.keyboard.press('1');
		await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '1D');
	}

	const settingsOpener = page.getByTestId('settings-btn');
	await settingsOpener.click();
	await checkDialog();
	await page.getByTestId('chart-bg-mode-solid').click();
	await page.getByLabel('Background color', { exact: true }).fill('#123456');
	await expect(page.getByLabel('Background color', { exact: true })).toHaveValue('#123456');
	await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
	await page.getByTestId('alpaca-key-id-input').fill('UNSAVED');
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(settingsOpener).toBeFocused();

	await settingsOpener.click();
	await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
	await expect(page.getByTestId('alpaca-key-id-input')).toHaveValue('');
	await page.getByRole('dialog').getByRole('button', { name: /close/i }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByRole('button', { name: 'Indicators', exact: true }).click();
	await page.getByRole('checkbox', { name: 'RSI', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Bollinger Bands', exact: true }).click();
	await page.getByRole('button', { name: 'Indicators', exact: true }).click();
	for (const name of ['RSI Settings', 'Bollinger Bands settings']) {
		await page.getByRole('button', { name, exact: true }).click();
		await checkDialog();
		if (name === 'RSI Settings') {
			await page.getByLabel('RSI length', { exact: true }).fill('21');
			await expect(page.getByTestId('rsi-readout')).toContainText('21');
		}
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await expect(page.getByRole('dialog')).toHaveCount(0);
	}

	for (const tool of ['rectangle', 'fibonacci-retracement', 'ray']) {
		await page.getByTestId(`tool-${tool}`).click();
		await drawOnCanvas(page, 0.25, 0.3, 0.55, 0.55);
		const box = await page.getByTestId('candlestick-canvas').boundingBox();
		if (!box) throw new Error('Missing canvas');
		await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.55);
		await page
			.getByRole('toolbar')
			.getByRole('button', { name: /settings/i })
			.click();
		await checkDialog();
		await expect(
			page.getByTestId(`${tool === 'fibonacci-retracement' ? 'fibonacci' : tool}-settings-modal`)
		).toBeVisible();
		if (tool === 'rectangle') {
			await page.getByRole('dialog').getByLabel('Border color', { exact: true }).fill('#ff0000');
		}
		const count = await chartPage.getAttribute('data-drawing-count');
		const canvas = await page.getByTestId('candlestick-canvas').boundingBox();
		if (!canvas) throw new Error('Missing canvas');
		await page.mouse.click(canvas.x + 5, canvas.y + 5);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(chartPage).toHaveAttribute('data-drawing-count', count!);
		// The dismissing click must leave the selected Drawing and its edits intact.
		await expect(
			page.getByRole('toolbar').getByRole('button', { name: /settings/i })
		).toBeVisible();
		if (tool === 'rectangle') {
			await page.reload();
			await expect(chartPage).toHaveAttribute('data-drawing-count', count!);
			const restored = await page.getByTestId('candlestick-canvas').boundingBox();
			if (!restored) throw new Error('Missing canvas');
			await page.mouse.click(restored.x + restored.width * 0.4, restored.y + restored.height * 0.3);
			await page
				.getByRole('toolbar')
				.getByRole('button', { name: /settings/i })
				.click();
			await expect(
				page.getByRole('dialog').getByLabel('Border color', { exact: true })
			).toHaveValue('#ff0000');
			await page.getByRole('button', { name: 'Done', exact: true }).click();
		}
	}
	await page.keyboard.press('1');
	await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '1H');
});

test('transparent Settings barrier blocks chart zoom and dialog drags until dismissal', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	await expect(page.getByTestId('desktop-chart-page')).toHaveAttribute(
		'data-loaded-timeframe',
		'1D'
	);
	await page.getByTestId('settings-btn').click();
	const dialog = page.getByRole('dialog');
	const canvas = await page.getByTestId('candlestick-canvas').boundingBox();
	if (!canvas) throw new Error('Missing canvas');
	const clip = { x: canvas.x + 20, y: canvas.y + 80, width: 100, height: 200 };
	const before = await page.screenshot({ clip });
	await page.mouse.move(clip.x + 10, clip.y + 10);
	await page.mouse.wheel(0, -400);
	await expect(dialog).toBeVisible();
	const heading = await dialog.getByRole('heading').boundingBox();
	if (!heading) throw new Error('Missing heading');
	await page.mouse.move(heading.x + 10, heading.y + 5);
	await page.mouse.down();
	await page.mouse.move(heading.x + 80, heading.y + 5, { steps: 5 });
	await page.mouse.up();
	await expect.poll(async () => (await page.screenshot({ clip })).equals(before)).toBe(true);
	await page.mouse.click(clip.x + 10, clip.y + 10);
	await expect(dialog).toHaveCount(0);
	await page.mouse.wheel(0, -400);
	await page.mouse.move(0, 0);
	await expect.poll(async () => (await page.screenshot({ clip })).equals(before)).toBe(false);
});

test('adds automatic archive history while the chart remains usable', async ({ page }) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	const chart = page.getByTestId('desktop-chart-page');
	await expect(chart).toHaveAttribute('data-loaded-timeframe', '1D');
	await expect(chart).toHaveAttribute('data-candle-count', '24');
	await page.evaluate(() =>
		(
			window as unknown as { __MOCK_DESKTOP__: { finishHistory(): void } }
		).__MOCK_DESKTOP__.finishHistory()
	);
	await expect(chart).toHaveAttribute('data-candle-count', '25');
	await page.keyboard.press('1');
	await expect(chart).toHaveAttribute('data-loaded-timeframe', '1H');
	await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'live');
});

test('remembers Magnet Mode independently from the active Drawing tool and leaves M unbound', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	const magnet = page.getByRole('button', { name: 'Magnet Mode', exact: true });
	await expect(magnet).toHaveAttribute('aria-pressed', 'false');
	await page.getByTestId('tool-ray').click();
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await page.getByRole('menuitemradio', { name: 'Strong' }).click();
	await expect(magnet).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('tool-ray')).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('m');
	await expect(magnet).toHaveAttribute('aria-pressed', 'true');
	await magnet.click();
	await expect(magnet).toHaveAttribute('aria-pressed', 'false');
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await expect(page.getByRole('menuitemradio', { name: 'Strong' })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toHaveCount(0);
	await magnet.click();
	await expect(magnet).toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await page.getByRole('menuitemradio', { name: 'Weak' }).click();
	await expect(magnet).toHaveAttribute('aria-pressed', 'true');
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await page.getByTestId('tool-pointer').click();
	await expect(page.getByRole('menu')).toHaveCount(0);
});

test('protects Drawings globally while allowing navigation, creation, and unlocked copies', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	const chart = page.getByTestId('desktop-chart-page');
	await expect(chart).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await page.getByTestId('tool-rectangle').click();
	await drawOnCanvas(page, 0.25, 0.3, 0.55, 0.55);
	await expect(chart).toHaveAttribute('data-drawing-count', '1');
	const canvas = page.getByTestId('candlestick-canvas');
	const box = (await canvas.boundingBox())!;
	await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.4);
	const toolbar = page.getByTestId('rectangle-floating-toolbar');
	await toolbar.getByRole('button', { name: 'Lock Drawing', exact: true }).click();
	await page.keyboard.press('Delete');
	await page.keyboard.press('Backspace');
	await expect(toolbar.getByRole('button', { name: 'Delete rectangle' })).toBeDisabled();
	await page.getByRole('button', { name: 'Lock All Drawings', exact: true }).click();
	await expect(toolbar.getByRole('button', { name: 'Unlock Drawing', exact: true })).toBeDisabled();
	await expect(
		toolbar.getByRole('button', { name: 'Unlock Drawing', exact: true }).locator('..')
	).toHaveAttribute('title', /left toolbar/);
	await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.4);
	await page.keyboard.press('Control+c');
	await page.keyboard.press('Control+v');
	await expect(chart).toHaveAttribute('data-drawing-count', '2');
	await expect(toolbar.getByRole('button', { name: 'Delete rectangle' })).toBeDisabled();
	await page.getByRole('button', { name: 'Lock All Drawings', exact: true }).click();
	await expect(toolbar.getByRole('button', { name: 'Lock Drawing', exact: true })).toBeEnabled();
	await expect(toolbar.getByRole('button', { name: 'Delete rectangle' })).toBeEnabled();
	await page.getByRole('button', { name: 'Lock All Drawings', exact: true }).click();
	await page.getByTestId('tool-ray').click();
	await drawOnCanvas(page, 0.65, 0.65, 0.8, 0.4);
	await expect(chart).toHaveAttribute('data-drawing-count', '3');
	await expect
		.poll(() =>
			page.evaluate(() => {
				const w = window as unknown as {
					__MOCK_DESKTOP__: { getPersistedPreferences: () => { lockAllDrawings: boolean } };
				};
				return w.__MOCK_DESKTOP__.getPersistedPreferences().lockAllDrawings;
			})
		)
		.toBe(true);
	await page.reload();
	await expect(
		page.getByRole('button', { name: 'Lock All Drawings', exact: true })
	).toHaveAttribute('aria-pressed', 'true');
	await expect(chart).toHaveAttribute('data-drawing-count', '3');
});

test('places, drags, edits, copies, and deletes a Horizontal Line Drawing', async ({ page }) => {
	await installMockDesktopIpc(page);
	await page.goto('/');
	const chart = page.getByTestId('desktop-chart-page');
	await expect(chart).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	const canvas = page.getByTestId('candlestick-canvas');
	const box = (await canvas.boundingBox())!;

	// Enable Strong Magnet Mode and select Horizontal Line tool
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await page.getByRole('menuitemradio', { name: 'Strong' }).click();
	await page.getByTestId('tool-horizontal-line').click();
	await expect(page.getByTestId('tool-horizontal-line')).toHaveAttribute('aria-pressed', 'true');

	// Hover over plot for live preview, then single-click to place immediately
	const x = box.x + box.width * 0.4;
	const y = box.y + box.height * 0.4;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.up();

	await expect(chart).toHaveAttribute('data-drawing-count', '1');
	await expect(page.getByTestId('tool-pointer')).toHaveAttribute('aria-pressed', 'true');

	// Floating toolbar exposes Settings, Lock, and Delete only
	const toolbar = page.getByTestId('horizontal-line-floating-toolbar');
	await expect(toolbar).toBeVisible();

	// Open Settings Dialog and verify Price-only Coordinates + showPriceLabel toggle
	await toolbar.getByTestId('toolbar-settings-btn').click();
	const modal = page.getByTestId('horizontal-line-settings-modal');
	await expect(modal).toBeVisible();
	await expect(modal.getByTestId('settings-time-1')).toHaveCount(0);

	const showPriceLabel = modal.getByTestId('horizontal-line-show-price-label');
	await expect(showPriceLabel).toBeChecked();
	await showPriceLabel.uncheck();
	await expect(showPriceLabel).not.toBeChecked();

	const priceInput = modal.getByTestId('settings-price-1');
	const initialPrice = Number(await priceInput.inputValue());
	await priceInput.fill('abc');
	await modal.getByTestId('settings-apply-coordinates').click();
	await expect(modal.getByTestId('settings-coordinates-error')).toBeVisible();

	await priceInput.fill(String(Math.round(initialPrice + 10)));
	await modal.getByTestId('settings-apply-coordinates').click();
	await expect(modal.getByTestId('settings-coordinates-error')).toHaveCount(0);

	// Close Settings Dialog, blur toolbar focus, and copy/paste
	await page.keyboard.press('Escape');
	await expect(modal).toHaveCount(0);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('Control+c');
	await page.keyboard.press('Control+v');
	await expect(chart).toHaveAttribute('data-drawing-count', '2');

	// Delete the pasted copy via floating toolbar
	await toolbar.getByTestId('toolbar-delete-btn').click();
	await expect(chart).toHaveAttribute('data-drawing-count', '1');
});

test('charts a single-Instrument arithmetic expression, updates live Forming Candles, suppresses volume, and restores ordinary charts on switch back', async ({
	page
}) => {
	await installMockDesktopIpc(page, { alpacaConfigured: true });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const chartContainer = page.locator('.chart-container');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(page.getByTestId('legend-volume')).toBeVisible();
	await expect(chartContainer).toHaveAttribute('data-hide-volume', 'false');

	const baseClose = Number(await chartPage.getAttribute('data-latest-close'));
	expect(baseClose).toBeGreaterThan(0);

	// Open switcher and verify invalid expressions are rejected inline without replacing selection
	await page.getByTestId('instrument-switcher-trigger').click();
	const searchInput = page.getByTestId('instrument-search-input');
	for (const invalid of ['BTCUSD / 0', '42', 'BTCUSD *']) {
		await searchInput.fill(invalid);
		await searchInput.press('Enter');
		await expect(page.getByTestId('expression-error')).toBeVisible();
		await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	}

	// Enter BTCUSD * 3 / 2 and verify 1.5x scaling + volume suppression
	await searchInput.fill('BTCUSD * 3 / 2');
	await searchInput.press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD * 3 / 2');
	await expect(chartPage).toHaveAttribute('data-latest-close', String((baseClose * 3) / 2));
	await expect(page.getByTestId('legend-volume')).toHaveCount(0);
	await expect(chartContainer).toHaveAttribute('data-hide-volume', 'true');

	// Verify IndicatorsMenu shows volume-dependent note while price-based Indicators remain usable
	await page.getByRole('button', { name: 'Indicators' }).click();
	await expect(page.getByTestId('indicators-volume-unavailable-note')).toBeVisible();
	await page.keyboard.press('Escape');

	// Push live Forming Candle update on KRAKEN:BTC/USD and verify 1.5x live scaling
	const ts = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getTimestamps: () => { currentDayOpenSec: number };
				};
			}
		).__MOCK_DESKTOP__.getTimestamps()
	);
	await page.evaluate((openTime) => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: { pushLiveFrame: (seq: number, records: unknown[]) => void };
			}
		).__MOCK_DESKTOP__.pushLiveFrame(2, [
			{
				kind: 'ohlc',
				update: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					volumeMode: 'total',
					openTime,
					open: 42000,
					high: 45000,
					low: 41000,
					close: 44000,
					volume: 120
				}
			}
		]);
	}, ts.currentDayOpenSec);

	await expect(chartPage).toHaveAttribute('data-latest-close', '66000');

	// Switch Timeframes and exercise pan/zoom on the expression chart
	for (const tf of ['1H', '4H', '1W', '1M'] as const) {
		await page.getByTestId(`timeframe-btn-${tf}`).click();
		await expect(chartPage).toHaveAttribute('data-loaded-timeframe', tf);
		await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD * 3 / 2');
	}

	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing canvas bounding box');
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
	await page.mouse.wheel(0, -120);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.5, { steps: 3 });
	await page.mouse.up();

	// Switch back to plain KRAKEN:BTC/USD via plain Pair search and verify volume is restored
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTC/USD');
	await page.getByTestId('instrument-search-input').press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(page.getByTestId('legend-volume')).toBeVisible();
	await expect(chartContainer).toHaveAttribute('data-hide-volume', 'false');
});

test('persists Drawings by canonical Chart Expression identity across spellings, Timeframes, distinct expressions, and ordinary Instruments', async ({
	page
}) => {
	await installMockDesktopIpc(page, { alpacaConfigured: true });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const canvas = page.getByTestId('candlestick-canvas');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');

	async function placeHorizontalLine(offsetYRatio: number): Promise<void> {
		const box = await canvas.boundingBox();
		if (!box) throw new Error('Missing canvas bounding box');
		await page.getByTestId('tool-horizontal-line').click();
		await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * offsetYRatio);
	}

	async function selectExpression(draft: string, expectedCanonical: string): Promise<void> {
		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');
		await searchInput.fill(draft);
		await searchInput.press('Enter');
		await expect(chartPage).toHaveAttribute('data-loaded-instrument', expectedCanonical);
	}

	// 1. Create 1 Drawing on ordinary Instrument KRAKEN:BTC/USD
	await placeHorizontalLine(0.45);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	// 2. Switch to Chart Expression BTCUSD * 3 / 2 — isolated from ordinary BTC/USD
	await selectExpression('BTCUSD * 3 / 2', 'KRAKEN:BTC/USD * 3 / 2');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');

	// Create 2 Drawings on KRAKEN:BTC/USD * 3 / 2 so counts distinguish it from ordinary BTC/USD
	await placeHorizontalLine(0.35);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');
	await placeHorizontalLine(0.6);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '2');

	// 3. Equivalent spellings (case, whitespace, redundant parens, explicit qualifier) and Timeframes share Drawings
	for (const tf of ['1H', '4H', '1D'] as const) {
		await page.getByTestId(`timeframe-btn-${tf}`).click();
		await expect(chartPage).toHaveAttribute('data-loaded-timeframe', tf);
		await expect(chartPage).toHaveAttribute('data-drawing-count', '2');
	}

	for (const equivalent of ['btcusd*3/2', '((KRAKEN:BTC/USD * 3) / 2)', 'kraken:btc-usd * 3 / 2']) {
		await selectExpression(equivalent, 'KRAKEN:BTC/USD * 3 / 2');
		await expect(chartPage).toHaveAttribute('data-drawing-count', '2');
	}

	// 4. Distinct operand order, meaningful grouping, operations, and reciprocal rewrites isolate Drawings
	const distinctCases: ReadonlyArray<[string, string]> = [
		['3 * BTCUSD / 2', '3 * KRAKEN:BTC/USD / 2'],
		['BTCUSD * (3 / 2)', 'KRAKEN:BTC/USD * (3 / 2)'],
		['BTCUSD * 3 * 2', 'KRAKEN:BTC/USD * 3 * 2'],
		['BTCUSD * 3 * (1 / 2)', 'KRAKEN:BTC/USD * 3 * (1 / 2)']
	];
	for (const [draft, canonical] of distinctCases) {
		await selectExpression(draft, canonical);
		await expect(chartPage).toHaveAttribute('data-drawing-count', '0');
	}

	// 5. Distinct Exchange choices own separate Drawings even for the same Pair
	await selectExpression('OKX:BTC/USDT * 2', 'OKX:BTC/USDT * 2');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');
	await placeHorizontalLine(0.5);
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	await selectExpression('KRAKEN:BTC/USDT * 2', 'KRAKEN:BTC/USDT * 2');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');

	await selectExpression('(okx:btc-usdt*2)', 'OKX:BTC/USDT * 2');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	// 6. Switching away and back restores both ordinary Instrument Drawings and expression Drawings
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTC/USD');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	await selectExpression('((kraken:btc/usd * 3) / 2)', 'KRAKEN:BTC/USD * 3 / 2');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '2');
});

test('charts multi-Instrument ratios with theoretical bounds disclosure and simultaneous live delivery', async ({
	page
}) => {
	await installMockDesktopIpc(page, { alpacaConfigured: true, alpacaFeed: 'iex' });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(page.getByTestId('legend-theoretical-bounds')).toHaveCount(0);

	// Enter AAPL / NVDA and confirm multi-Instrument chart + visible theoretical bounds disclosure
	await page.getByTestId('instrument-switcher-trigger').click();
	const searchInput = page.getByTestId('instrument-search-input');
	await searchInput.fill('AAPL / NVDA');
	await searchInput.press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL / NASDAQ:NVDA');
	await expect(page.getByTestId('legend-theoretical-bounds')).toBeVisible();
	await expect(page.getByTestId('legend-theoretical-bounds')).toContainText('Theoretical bounds');
	await expect(page.getByTestId('legend-volume')).toHaveCount(0);

	// Push simultaneous live updates for AAPL [200, 220, 190, 210] and NVDA [100, 120, 90, 105]
	const ts = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					getTimestamps: () => { currentDayOpenSec: number };
				};
			}
		).__MOCK_DESKTOP__.getTimestamps()
	);
	await page.evaluate((openTime) => {
		const mock = (
			window as unknown as {
				__MOCK_DESKTOP__: {
					pushLiveFrame: (seq: number, records: unknown[], instrument?: string) => void;
				};
			}
		).__MOCK_DESKTOP__;
		mock.pushLiveFrame(
			2,
			[
				{
					kind: 'ohlc',
					update: {
						instrument: 'NASDAQ:AAPL',
						timeframe: '1D',
						volumeMode: 'total',
						openTime,
						open: 200,
						high: 220,
						low: 190,
						close: 210,
						volume: 1000
					}
				}
			],
			'NASDAQ:AAPL'
		);
		mock.pushLiveFrame(
			2,
			[
				{
					kind: 'ohlc',
					update: {
						instrument: 'NASDAQ:NVDA',
						timeframe: '1D',
						volumeMode: 'total',
						openTime,
						open: 100,
						high: 120,
						low: 90,
						close: 105,
						volume: 2000
					}
				}
			],
			'NASDAQ:NVDA'
		);
	}, ts.currentDayOpenSec);

	await expect(chartPage).toHaveAttribute('data-latest-close', '2');

	// Update NVDA alone and verify the forming ratio recalculates using AAPL's latest bucket values
	await page.evaluate((openTime) => {
		const mock = (
			window as unknown as {
				__MOCK_DESKTOP__: {
					pushLiveFrame: (seq: number, records: unknown[], instrument?: string) => void;
				};
			}
		).__MOCK_DESKTOP__;
		mock.pushLiveFrame(
			3,
			[
				{
					kind: 'ohlc',
					update: {
						instrument: 'NASDAQ:NVDA',
						timeframe: '1D',
						volumeMode: 'total',
						openTime,
						open: 100,
						high: 120,
						low: 90,
						close: 100,
						volume: 2500
					}
				}
			],
			'NASDAQ:NVDA'
		);
	}, ts.currentDayOpenSec);

	await expect(chartPage).toHaveAttribute('data-latest-close', '2.1');

	// Chart the same Pair on two Exchanges explicitly
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('KRAKEN:BTCUSDT / OKX:BTCUSDT');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute(
		'data-loaded-instrument',
		'KRAKEN:BTC/USDT / OKX:BTC/USDT'
	);
	await expect(page.getByTestId('legend-theoretical-bounds')).toBeVisible();

	// Switch back to plain BTC/USD and confirm theoretical bounds disclosure is removed
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTC/USD');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(page.getByTestId('legend-theoretical-bounds')).toHaveCount(0);
	await expect(page.getByTestId('legend-volume')).toBeVisible();
});

test('supports expression-aware cursor editing, Exchange disambiguation, compact header reopening, and Escape cancellation', async ({
	page
}) => {
	await installMockDesktopIpc(page, { alpacaConfigured: true });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const activeHeader = page.getByTestId('active-instrument');
	const searchInput = page.getByTestId('instrument-search-input');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Open with slash shortcut and apply a unique single-Instrument expression
	await page.keyboard.press('/');
	await expect(searchInput).toBeFocused();
	await searchInput.fill('BTCUSD * 3 / 2');
	await searchInput.press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD * 3 / 2');
	await expect(activeHeader).toHaveText('BTCUSD * 3 / 2');

	// Click header to reopen fully qualified text, then replace only the first operand via autocomplete
	await page.getByTestId('instrument-switcher-trigger').click();
	await expect(searchInput).toHaveValue('KRAKEN:BTC/USD * 3 / 2');

	await searchInput.evaluate((el: HTMLInputElement) => {
		el.setSelectionRange(0, 'KRAKEN:BTC/USD'.length);
	});
	await page.keyboard.type('eth');
	await expect(searchInput).toHaveValue('eth * 3 / 2');
	await expect(page.getByTestId('instrument-option')).toHaveCount(1);
	await expect(page.getByTestId('instrument-option').first()).toHaveAttribute(
		'data-instrument',
		'KRAKEN:ETH/USD'
	);

	await searchInput.press('ArrowDown');
	await searchInput.press('Enter');
	await expect(searchInput).toHaveValue('ETHUSD * 3 / 2');
	await searchInput.press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD * 3 / 2');
	await expect(activeHeader).toHaveText('ETHUSD * 3 / 2');

	// Open with Ctrl+K and resolve an ambiguous Exchange operand in place
	await page.keyboard.press('Control+k');
	await expect(searchInput).toBeVisible();
	await searchInput.fill('BTCUSDT * 2');
	await searchInput.press('Enter');

	await expect(page.getByTestId('expression-error')).toBeVisible();
	await expect(searchInput).toHaveAttribute('aria-invalid', 'true');
	await expect(searchInput).toHaveValue('BTCUSDT * 2');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD * 3 / 2');

	// Pick OKX:BTC/USDT via keyboard navigation (ArrowDown -> KRAKEN, ArrowDown -> OKX, Enter)
	await searchInput.press('ArrowDown');
	await searchInput.press('ArrowDown');
	await searchInput.press('Enter');
	await expect(searchInput).toHaveValue('OKX:BTC/USDT * 2');
	await expect(page.getByTestId('expression-error')).toHaveCount(0);

	// Apply and verify compact header keeps the Exchange qualifier while click reopens fully qualified
	await searchInput.press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'OKX:BTC/USDT * 2');
	await expect(activeHeader).toHaveText('OKX:BTCUSDT * 2');

	await page.getByTestId('instrument-switcher-trigger').click();
	await expect(searchInput).toHaveValue('OKX:BTC/USDT * 2');

	// Invalid draft preserves draft and chart; Escape cancels cleanly
	await searchInput.fill('AAPL / NOPE');
	await searchInput.press('Enter');
	await expect(page.getByTestId('expression-error')).toBeVisible();
	await expect(searchInput).toHaveValue('AAPL / NOPE');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'OKX:BTC/USDT * 2');

	await searchInput.press('Escape');
	await expect(searchInput).toHaveCount(0);
	await expect(activeHeader).toHaveText('OKX:BTCUSDT * 2');

	// Ordinary hyphenated Pair search still selects plain Instrument
	await page.getByTestId('instrument-switcher-trigger').click();
	await searchInput.fill('BTC-USD');
	await searchInput.press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(activeHeader).toHaveText('KRAKEN:BTC/USD');
});

test('supports signed prices, adaptive precision for tiny ratios, zoom, and automatic log scale restoration', async ({
	page
}) => {
	await installMockDesktopIpc(page, { alpacaConfigured: true });
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const chartContainer = page.locator('.chart-container');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Enable logarithmic Price Scale preference on an all-positive chart
	const logBtn = page.getByTestId('toggle-log');
	await logBtn.click();
	await expect(logBtn).toHaveAttribute('aria-pressed', 'true');
	await expect(chartContainer).toHaveAttribute('data-price-scale-mode', 'log');
	await expect(chartContainer).toHaveAttribute('data-preferred-price-scale-mode', 'log');

	// 1. Tiny scaled expression: values around 4.3e-7 must stay distinguishable from zero
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTCUSD / 100000000000');
	await page.getByTestId('instrument-search-input').press('Enter');

	await expect(chartPage).toHaveAttribute(
		'data-loaded-instrument',
		'KRAKEN:BTC/USD / 100000000000'
	);
	const tinyClose = await page.getByTestId('legend-close').textContent();
	expect(tinyClose).toBeTruthy();
	expect(tinyClose!.trim()).not.toBe('0');
	expect(tinyClose!.trim()).not.toBe('0.000000');
	expect(tinyClose!.trim()).toMatch(/e-7$/);

	// Zoom in on the chart and price scale without collapsing tiny values
	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing canvas bounding box');
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
	await page.mouse.wheel(0, -180);
	// Vertical drag on the Price Scale gutter (rightmost 76px)
	const priceScaleX = box.x + box.width - 30;
	await page.mouse.move(priceScaleX, box.y + box.height * 0.5);
	await page.mouse.down();
	await page.mouse.move(priceScaleX, box.y + box.height * 0.35, { steps: 4 });
	await page.mouse.up();
	await expect(page.getByTestId('legend-close')).not.toHaveText('0');
	// Reset auto-fit via double-click on Price Scale
	await page.mouse.dblclick(priceScaleX, box.y + box.height * 0.5);

	// 2. Shifted expression crossing zero & negative: auto-switches to linear without losing log preference
	// Mock BTC/USD latest 1D candle opens at 42920, so subtracting 42930 sets open to -10
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTCUSD - 42930');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD - 42930');

	const ts = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: { getTimestamps: () => { currentDayOpenSec: number } };
			}
		).__MOCK_DESKTOP__.getTimestamps()
	);
	await page.evaluate((openTime) => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: { pushLiveFrame: (seq: number, records: unknown[]) => void };
			}
		).__MOCK_DESKTOP__.pushLiveFrame(2, [
			{
				kind: 'ohlc',
				update: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					volumeMode: 'total',
					openTime,
					open: 42920,
					high: 42935,
					low: 42915,
					close: 42925,
					volume: 100
				}
			}
		]);
	}, ts.currentDayOpenSec);

	// Move from -10 to -5 shows +5 absolute change and em dash percentage change
	await expect(page.getByTestId('legend-open')).toHaveText('-10');
	await expect(page.getByTestId('legend-close')).toHaveText('-5');
	await expect(page.getByTestId('legend-change')).toHaveText('+5 (—)');

	// Auto-fallback to linear while preserving persisted log preference
	await expect(chartContainer).toHaveAttribute('data-price-scale-mode', 'linear');
	await expect(chartContainer).toHaveAttribute('data-preferred-price-scale-mode', 'log');
	await expect(logBtn).toHaveAttribute('aria-pressed', 'false');

	await expect
		.poll(async () =>
			page.evaluate(
				() =>
					(
						window as unknown as {
							__MOCK_DESKTOP__: {
								getPersistedPreferences: () => { priceScale: { mode: string } };
							};
						}
					).__MOCK_DESKTOP__.getPersistedPreferences().priceScale.mode
			)
		)
		.toBe('log');

	// 3. Switch back to positive scaled expression -> logarithmic preference automatically restores
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTCUSD / 1000000000');
	await page.getByTestId('instrument-search-input').press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD / 1000000000');
	await expect(chartContainer).toHaveAttribute('data-price-scale-mode', 'log');
	await expect(chartContainer).toHaveAttribute('data-preferred-price-scale-mode', 'log');
	await expect(logBtn).toHaveAttribute('aria-pressed', 'true');
});

test('aligns mixed-market BTCUSD / AAPL across DST, skips weekends, updates after Apple closes, and expands shared history', async ({
	page
}) => {
	const utc = (iso: string) => Math.floor(Date.parse(iso) / 1000);
	const wedUtc = utc('2025-03-05T00:00:00Z');
	const thuUtc = utc('2025-03-06T00:00:00Z');
	const friUtc = utc('2025-03-07T00:00:00Z');
	const satUtc = utc('2025-03-08T00:00:00Z');
	const sunUtc = utc('2025-03-09T00:00:00Z');
	const monUtc = utc('2025-03-10T00:00:00Z');

	const wedNy = utc('2025-03-05T05:00:00Z');
	const thuNy = utc('2025-03-06T05:00:00Z');
	const friNy = utc('2025-03-07T05:00:00Z');
	const monNy = utc('2025-03-10T04:00:00Z'); // post spring-forward DST (EDT)

	await installMockDesktopIpc(page, {
		alpacaConfigured: true,
		alpacaFeed: 'iex',
		customSeriesByKey: {
			'KRAKEN:BTC/USD:1D': [
				{
					openTime: friUtc,
					open: 90_000,
					high: 92_000,
					low: 88_000,
					close: 90_000,
					volume: 500,
					isClosed: true
				},
				{
					openTime: satUtc,
					open: 90_000,
					high: 93_000,
					low: 89_000,
					close: 92_000,
					volume: 300,
					isClosed: true
				},
				{
					openTime: sunUtc,
					open: 92_000,
					high: 94_000,
					low: 91_000,
					close: 93_000,
					volume: 350,
					isClosed: true
				},
				{
					openTime: monUtc,
					open: 90_000,
					high: 92_000,
					low: 88_000,
					close: 90_000,
					volume: 400,
					isClosed: false
				}
			],
			'NASDAQ:AAPL:1D': [
				{
					openTime: wedNy,
					open: 190,
					high: 195,
					low: 185,
					close: 192,
					volume: 900_000,
					isClosed: true
				},
				{
					openTime: thuNy,
					open: 192,
					high: 200,
					low: 190,
					close: 198,
					volume: 950_000,
					isClosed: true
				},
				{
					openTime: friNy,
					open: 200,
					high: 205,
					low: 195,
					close: 200,
					volume: 1_000_000,
					isClosed: true
				},
				{
					openTime: monNy,
					open: 200,
					high: 204,
					low: 196,
					close: 200,
					volume: 800_000,
					isClosed: false
				}
			]
		},
		customBackfillByKey: {
			'KRAKEN:BTC/USD:1D': [
				{
					openTime: wedUtc,
					open: 86_000,
					high: 88_000,
					low: 84_000,
					close: 87_000,
					volume: 400,
					isClosed: true
				},
				{
					openTime: thuUtc,
					open: 87_000,
					high: 90_000,
					low: 86_000,
					close: 89_000,
					volume: 450,
					isClosed: true
				},
				{
					openTime: friUtc,
					open: 90_000,
					high: 92_000,
					low: 88_000,
					close: 90_000,
					volume: 500,
					isClosed: true
				}
			]
		}
	});
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Chart BTCUSD / AAPL -> only Friday & Monday match (Sat/Sun omitted, EST/EDT aligned)
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTCUSD / AAPL');
	await page.getByTestId('instrument-search-input').press('Enter');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD / NASDAQ:AAPL');
	await expect(chartPage).toHaveAttribute('data-candle-count', '2');
	await expect(chartPage).toHaveAttribute('data-latest-close', '450');

	// Apple closes while Bitcoin keeps ticking -> ratio continues updating after Apple closes
	await page.evaluate(
		({ monNyTime, monUtcTime }) => {
			const mock = (
				window as unknown as {
					__MOCK_DESKTOP__: {
						pushLiveFrame: (seq: number, records: unknown[], instrument?: string) => void;
					};
				}
			).__MOCK_DESKTOP__;
			mock.pushLiveFrame(
				2,
				[
					{
						kind: 'ohlc',
						update: {
							instrument: 'NASDAQ:AAPL',
							timeframe: '1D',
							volumeMode: 'total',
							openTime: monNyTime,
							open: 200,
							high: 204,
							low: 196,
							close: 200,
							volume: 1_100_000,
							isClosed: true
						}
					},
					{ kind: 'status', status: 'market_closed' }
				],
				'NASDAQ:AAPL'
			);
			mock.pushLiveFrame(
				2,
				[
					{
						kind: 'ohlc',
						update: {
							instrument: 'KRAKEN:BTC/USD',
							timeframe: '1D',
							volumeMode: 'total',
							openTime: monUtcTime,
							open: 90_000,
							high: 94_000,
							low: 88_000,
							close: 94_000,
							volume: 650
						}
					}
				],
				'KRAKEN:BTC/USD'
			);
		},
		{ monNyTime: monNy, monUtcTime: monUtc }
	);

	await expect(chartPage).toHaveAttribute('data-latest-close', '470');
	await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'live');

	// Resolve Kraken archive backfill -> shared history expands from 2 to 4 Candles while keeping live close
	await page.evaluate(() =>
		(
			window as unknown as { __MOCK_DESKTOP__: { finishHistory(): void } }
		).__MOCK_DESKTOP__.finishHistory()
	);
	await expect(chartPage).toHaveAttribute('data-candle-count', '4');
	await expect(chartPage).toHaveAttribute('data-latest-close', '470');
});

test('enforces expression complexity limits at and beyond each boundary without disrupting active deliveries', async ({
	page
}) => {
	const extraStocks = ['MSFT', 'GOOG', 'AMZN', 'META'].map((symbol) => ({
		id: `NASDAQ:${symbol}`,
		provider: 'alpaca' as const,
		assetClass: 'us_equity' as const,
		exchange: 'NASDAQ',
		symbol,
		displayName: `${symbol} Inc.`,
		base: null,
		quote: null,
		wireSymbol: symbol,
		priceDecimals: 2,
		volumeDecimals: 0
	}));

	await installMockDesktopIpc(page, {
		alpacaConfigured: true,
		extraInstruments: extraStocks
	});
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	const trigger = page.getByTestId('instrument-switcher-trigger');
	const searchInput = page.getByTestId('instrument-search-input');
	const errorBanner = page.getByTestId('expression-error');

	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	const getLiveState = () =>
		page.evaluate(() =>
			(
				window as unknown as {
					__MOCK_DESKTOP__: {
						getLiveState: () => {
							subscriptions: Array<{ instrument: string }>;
							activeSubscriptions: Array<{ instrument: string }>;
							unsubscribedCount: number;
							loadCandlesCalls: number;
						};
					};
				}
			).__MOCK_DESKTOP__.getLiveState()
		);

	// Wait for initial live subscription to settle and open switcher once so catalog is populated
	await expect.poll(async () => (await getLiveState()).activeSubscriptions.length).toBe(1);
	await trigger.click();
	await expect(page.getByTestId('instrument-option').first()).toBeVisible();

	const baseline = await getLiveState();

	// 1. Reject one above each limit: 513 chars, 17 parens, 11 distinct Instruments (counting Exchanges separately)
	const over513 = `BTCUSD + 1000${' + 1'.repeat(125)}`;
	expect(over513.length).toBe(513);
	await searchInput.fill(over513);
	await searchInput.press('Enter');
	await expect(errorBanner).toBeVisible();
	await expect(errorBanner).toContainText('512');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	await searchInput.fill(`${'('.repeat(17)}BTCUSD * 2${')'.repeat(17)}`);
	await searchInput.press('Enter');
	await expect(errorBanner).toBeVisible();
	await expect(errorBanner).toContainText('16');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	const tenDistinctWithRepeats =
		'BTCUSD + KRAKEN:BTCUSDT + OKX:BTCUSDT + ETHUSD + AAPL + NVDA + BRK.B + MSFT + GOOG + AMZN + AAPL + BTCUSD';
	await searchInput.fill(`${tenDistinctWithRepeats} + META`);
	await searchInput.press('Enter');
	await expect(errorBanner).toBeVisible();
	await expect(errorBanner).toContainText('10');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Rejected drafts must not start market requests or disrupt active deliveries
	const afterRejections = await getLiveState();
	expect(afterRejections.loadCandlesCalls).toBe(baseline.loadCandlesCalls);
	expect(afterRejections.subscriptions.length).toBe(baseline.subscriptions.length);
	expect(afterRejections.unsubscribedCount).toBe(baseline.unsubscribedCount);

	// Active delivery on KRAKEN:BTC/USD still updates after rejections
	await searchInput.press('Escape');
	const ts = await page.evaluate(() =>
		(
			window as unknown as {
				__MOCK_DESKTOP__: { getTimestamps: () => { currentDayOpenSec: number } };
			}
		).__MOCK_DESKTOP__.getTimestamps()
	);
	await page.evaluate((openTime) => {
		(
			window as unknown as {
				__MOCK_DESKTOP__: {
					pushLiveFrame: (seq: number, records: unknown[], instrument?: string) => void;
				};
			}
		).__MOCK_DESKTOP__.pushLiveFrame(
			2,
			[
				{
					kind: 'ohlc',
					update: {
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						volumeMode: 'total',
						openTime,
						open: 42920,
						high: 43200,
						low: 42900,
						close: 43123.5,
						volume: 150
					}
				}
			],
			'KRAKEN:BTC/USD'
		);
	}, ts.currentDayOpenSec);
	await expect(page.getByTestId('legend-close')).toHaveText('43,123.5');

	// 2. Accept exact 16 levels of parentheses
	await trigger.click();
	await searchInput.fill(`${'('.repeat(16)}BTCUSD * 2${')'.repeat(16)}`);
	await searchInput.press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD * 2');

	// 3. Accept exact 512 characters
	const exact512 = `BTCUSD + 100${' + 1'.repeat(125)}`;
	expect(exact512.length).toBe(512);
	await trigger.click();
	await searchInput.fill(exact512);
	await searchInput.press('Enter');
	await expect(chartPage).toHaveAttribute(
		'data-loaded-instrument',
		`KRAKEN:BTC/USD + 100${' + 1'.repeat(125)}`
	);

	// 4. Accept exact 10 distinct Instruments (with repeats & separate Exchanges) -> exactly 10 loads & 10 active subscriptions
	const beforeTen = await getLiveState();
	await trigger.click();
	await searchInput.fill(tenDistinctWithRepeats);
	await searchInput.press('Enter');
	await expect.poll(async () => (await getLiveState()).activeSubscriptions.length).toBe(10);
	const atTen = await getLiveState();
	expect(atTen.loadCandlesCalls - beforeTen.loadCandlesCalls).toBe(10);
	const activeIds = atTen.activeSubscriptions.map((s) => s.instrument).sort();
	expect(activeIds).toEqual([
		'KRAKEN:BTC/USD',
		'KRAKEN:BTC/USDT',
		'KRAKEN:ETH/USD',
		'NASDAQ:AAPL',
		'NASDAQ:AMZN',
		'NASDAQ:GOOG',
		'NASDAQ:MSFT',
		'NASDAQ:NVDA',
		'NYSE:BRK.B',
		'OKX:BTC/USDT'
	]);

	// 5. Switching back to a plain Instrument releases all 9 obsolete extra subscriptions
	await trigger.click();
	await searchInput.fill('ETH/USD');
	await searchInput.press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
	await expect
		.poll(async () => (await getLiveState()).activeSubscriptions.map((s) => s.instrument))
		.toEqual(['KRAKEN:ETH/USD']);
});

test('explains undefined-calculation gaps in AAPL / (NVDA - 100), resets Indicators across gaps, and preserves weekend continuity (#208)', async ({
	page
}) => {
	// 26 trading days with weekends omitted (Fri -> Mon), and an undefined-calculation gap in the middle
	// where NVDA ranges 90..120 (interior 0), 90..100 (upper endpoint 0), and 100..120 (lower endpoint 0).
	const weekdays: number[] = [];
	// Start Monday 2024-01-01T05:00:00Z (EST trading-day open)
	let daySec = Date.UTC(2024, 0, 1, 5, 0, 0) / 1000;
	while (weekdays.length < 26) {
		const dow = new Date(daySec * 1000).getUTCDay();
		if (dow !== 0 && dow !== 6) weekdays.push(daySec);
		daySec += 86400;
	}

	const aaplSeries = weekdays.map((openTime, i) => ({
		openTime,
		open: 200 + i,
		high: 210 + i,
		low: 195 + i,
		close: 202 + i,
		volume: 1000,
		isClosed: i < weekdays.length - 1
	}));

	const nvdaSeries = weekdays.map((openTime, i) => {
		// Indices 21, 22, 23: NVDA ranges 90-120, 90-100, 100-120 -> undefined calculation gaps
		if (i === 21) {
			return { openTime, open: 95, high: 120, low: 90, close: 110, volume: 1000, isClosed: true };
		}
		if (i === 22) {
			return { openTime, open: 92, high: 100, low: 90, close: 98, volume: 1000, isClosed: true };
		}
		if (i === 23) {
			return { openTime, open: 105, high: 120, low: 100, close: 115, volume: 1000, isClosed: true };
		}
		// Trailing forming candle (index 25): strictly defined (110..120) so only 2 candles after the gap -> RSI(14) & Bollinger(20) still warming up!
		return {
			openTime,
			open: 110 + (i % 4),
			high: 118 + (i % 4),
			low: 108 + (i % 4),
			close: 112 + (i % 4),
			volume: 1000,
			isClosed: i < weekdays.length - 1
		};
	});

	await installMockDesktopIpc(page, {
		alpacaConfigured: true,
		customSeriesByKey: {
			'NASDAQ:AAPL:1D': aaplSeries,
			'NASDAQ:NVDA:1D': nvdaSeries
		}
	});
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Constant-zero division stays invalid at entry
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('AAPL / 0');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(page.getByTestId('expression-error')).toContainText(/zero/i);
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Apply AAPL / (NVDA - 100)
	await page.getByTestId('instrument-search-input').fill('AAPL / (NVDA - 100)');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute(
		'data-loaded-instrument',
		'NASDAQ:AAPL / (NASDAQ:NVDA - 100)'
	);

	// Theoretical bounds disclosure visible, volume hidden
	await expect(page.getByTestId('legend-theoretical-bounds')).toBeVisible();
	await expect(page.getByTestId('legend-volume')).toHaveCount(0);

	// Enable RSI (default length 14) and Bollinger Bands (default length 20)
	await page.getByRole('button', { name: 'Indicators' }).click();
	await expect(page.getByTestId('indicators-volume-unavailable-note')).toBeVisible();
	await page.getByRole('checkbox', { name: 'RSI' }).click();
	await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
	await page.keyboard.press('Escape');

	// Latest candle (index 25) is only 2 slots after the gap at index 23 -> RSI(14) & Bollinger(20) are warming up ('—')
	await expect(page.getByTestId('rsi-readout')).toContainText('RSI (14) —');
	await expect(page.getByTestId('bollinger-readout')).toContainText('Middle —');

	// Hover over the gap candle (index 22, 3 slots left of latest index 25) and verify gap explanation
	const canvas = page.getByTestId('candlestick-canvas');
	const box = await canvas.boundingBox();
	if (!box) throw new Error('Missing canvas bounding box');
	// Default candleStep is 10px, DEFAULT_RIGHT_OFFSET_SLOTS is 8, priceScaleWidth is 76px.
	// Plot width = box.width - 76. Latest candle (idx 25) is ~8.5 slots from right edge of plot.
	const plotWidth = box.width - 76;
	const gapSlotX = box.x + plotWidth - (8.5 + 3) * 10;
	await page.mouse.move(gapSlotX, box.y + 120);
	await expect(page.getByTestId('legend-gap-reason')).toContainText(
		/Denominator range includes zero/i
	);
	await expect(page.getByTestId('legend-theoretical-bounds')).toBeVisible();

	// Hover over index 20 (5 slots left of latest, before the gap, spanning multiple weekends)
	// -> RSI(14) and Bollinger(20) are both active and numeric thanks to weekend continuity!
	const preGapSlotX = box.x + plotWidth - (8.5 + 5) * 10;
	await page.mouse.move(preGapSlotX, box.y + 120);
	await expect(page.getByTestId('legend-gap-reason')).toHaveCount(0);
	await expect(page.getByTestId('rsi-readout')).not.toContainText('RSI (14) —');
	await expect(page.getByTestId('bollinger-readout')).not.toContainText('Middle —');
});

test('creates, edits, and snaps Drawings at zero and negative prices across Timeframes while preserving positive-price Drawings', async ({
	page
}) => {
	await installMockDesktopIpc(page);
	await page.goto('/');

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

	// Switch to a signed Chart Expression whose candles span negative and positive prices
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('BTCUSD - 42930');
	await page.getByTestId('instrument-search-input').press('Enter');
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD - 42930');

	const canvas = page.getByTestId('candlestick-canvas');
	const box = (await canvas.boundingBox())!;

	// 1. Enable Strong Magnet Mode and place a Horizontal Line snapping to a negative OHLC value
	await page.getByRole('button', { name: 'Magnet strength' }).click();
	await page.getByRole('menuitemradio', { name: 'Strong' }).click();
	await page.getByTestId('tool-horizontal-line').click();
	await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
	await page.mouse.down();
	await page.mouse.up();
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');

	// Edit the Horizontal Line via Settings modal to 0 and then to a negative price
	await page
		.getByTestId('horizontal-line-floating-toolbar')
		.getByTestId('toolbar-settings-btn')
		.click();
	const hlineModal = page.getByTestId('horizontal-line-settings-modal');
	await expect(hlineModal).toBeVisible();
	const hlinePrice = hlineModal.getByTestId('settings-price-1');
	const snappedPrice = Number(await hlinePrice.inputValue());
	expect(snappedPrice).toBeLessThanOrEqual(0);

	await hlinePrice.fill('0');
	await hlineModal.getByTestId('settings-apply-coordinates').click();
	await expect(hlineModal.getByTestId('settings-coordinates-error')).toHaveCount(0);

	await hlinePrice.fill('-125.5');
	await hlineModal.getByTestId('settings-apply-coordinates').click();
	await expect(hlineModal.getByTestId('settings-coordinates-error')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(hlineModal).toHaveCount(0);

	// Turn off Magnet Mode for free placement of Rectangle, Ray, and Fibonacci Retracement
	await page.getByRole('button', { name: 'Magnet Mode', exact: true }).click();

	// 2. Create a Rectangle and set cross-zero anchors (-150 and +25) via Settings modal
	await page.getByTestId('tool-rectangle').click();
	await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.35);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.65, { steps: 5 });
	await page.mouse.up();
	await expect(chartPage).toHaveAttribute('data-drawing-count', '2');

	await page.getByTestId('rectangle-floating-toolbar').getByTestId('toolbar-settings-btn').click();
	const rectModal = page.getByTestId('rectangle-settings-modal');
	await expect(rectModal).toBeVisible();
	await rectModal.getByTestId('settings-price-1').fill('-150');
	await rectModal.getByTestId('settings-price-2').fill('25');
	await rectModal.getByTestId('settings-apply-coordinates').click();
	await expect(rectModal.getByTestId('settings-coordinates-error')).toHaveCount(0);
	await page.keyboard.press('Escape');

	// 3. Create a Ray with negative and zero anchors (-200 -> 0)
	await page.getByTestId('tool-ray').click();
	await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 5 });
	await page.mouse.up();
	await expect(chartPage).toHaveAttribute('data-drawing-count', '3');

	await page.getByTestId('ray-floating-toolbar').getByTestId('toolbar-settings-btn').click();
	const rayModal = page.getByTestId('ray-settings-modal');
	await expect(rayModal).toBeVisible();
	await rayModal.getByTestId('settings-price-1').fill('-200');
	await rayModal.getByTestId('settings-price-2').fill('0');
	await rayModal.getByTestId('settings-apply-coordinates').click();
	await expect(rayModal.getByTestId('settings-coordinates-error')).toHaveCount(0);
	await page.keyboard.press('Escape');

	// 4. Create a Fibonacci Retracement spanning across zero (-100 -> +100)
	await page.getByTestId('tool-fibonacci-retracement').click();
	await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.7);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.3, { steps: 5 });
	await page.mouse.up();
	await expect(chartPage).toHaveAttribute('data-drawing-count', '4');

	await page.getByTestId('fibonacci-floating-toolbar').getByTestId('toolbar-settings-btn').click();
	const fibModal = page.getByTestId('fibonacci-settings-modal');
	await expect(fibModal).toBeVisible();
	await fibModal.getByRole('tab', { name: 'Coordinates' }).click();
	await fibModal.getByTestId('settings-price-1').fill('-100');
	await fibModal.getByTestId('settings-price-2').fill('100');
	await fibModal.getByTestId('settings-apply-coordinates').click();
	await expect(fibModal.getByTestId('settings-coordinates-error')).toHaveCount(0);
	await page.keyboard.press('Escape');

	// 5. Switch Timeframe (1D -> 4H) and verify all 4 signed Drawings & anchors are preserved
	await page.getByRole('button', { name: '4H', exact: true }).click();
	await expect(chartPage).toHaveAttribute('data-loaded-timeframe', '4H');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '4');

	const persistedSigned = await page.evaluate(async () => {
		const res = await (
			window as unknown as {
				desktop: {
					invoke: (
						command: string,
						args: Record<string, unknown>
					) => Promise<{
						drawings: Array<{
							instrument: string;
							type: string;
							points: Array<{ price: number }>;
						}>;
					}>;
				};
			}
		).desktop.invoke('list_drawings', { instrument: 'KRAKEN:BTC/USD - 42930' });
		return res.drawings;
	});
	expect(
		persistedSigned.map((d) => ({ type: d.type, prices: d.points.map((p) => p.price) }))
	).toEqual([
		{ type: 'horizontal_line', prices: [-125.5] },
		{ type: 'rectangle', prices: [-150, 25] },
		{ type: 'ray', prices: [-200, 0] },
		{ type: 'fibonacci_retracement', prices: [-100, 100] }
	]);

	// 6. Switch back to ordinary positive-price Instrument and confirm positive Drawings still work
	await page.getByTestId('instrument-switcher-trigger').click();
	await page.getByTestId('instrument-search-input').fill('KRAKEN:BTC/USD');
	await page.locator('[data-instrument="KRAKEN:BTC/USD"]').click();
	await expect(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
	await expect(chartPage).toHaveAttribute('data-drawing-count', '0');

	await page.getByTestId('tool-horizontal-line').click();
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
	await page.mouse.down();
	await page.mouse.up();
	await expect(chartPage).toHaveAttribute('data-drawing-count', '1');
});
