import assert from 'node:assert/strict';
import process from 'node:process';

async function getAlpacaWsState(controlBaseUrl) {
	const res = await fetch(`${controlBaseUrl}/alpaca/ws/state`);
	assert.equal(res.status, 200);
	return res.json();
}

async function pushAlpacaWsFrame(controlBaseUrl, payload) {
	const res = await fetch(`${controlBaseUrl}/alpaca/ws/push`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(payload)
	});
	assert.equal(res.status, 200);
	return res.json();
}

async function setAlpacaClock(controlBaseUrl, state) {
	const res = await fetch(`${controlBaseUrl}/alpaca/clock`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(state)
	});
	assert.equal(res.status, 200);
	return res.json();
}

describe('Desktop Alpaca daily feeds, visible status, and Forming Candles', () => {
	it('delivers Delayed status and daily/weekly/monthly Forming Candles, then reflects Market Closed on clock closure', async () => {
		const controlBaseUrl = process.env.TRADINGEYE_E2E_CONTROL_URL;
		assert.ok(controlBaseUrl, 'Expected TRADINGEYE_E2E_CONTROL_URL to be set');

		await setAlpacaClock(controlBaseUrl, {
			isOpen: true,
			error: false,
			nextOpenOffsetMs: 3_600_000,
			nextCloseOffsetMs: 3_600_000
		});

		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		const statusBadge = await $('[data-testid="connection-status"]');
		await statusBadge.waitForExist({ timeout: 20_000 });

		// Configure Alpaca credentials via Provider Settings modal (default delayed_sip + Paper)
		const providerBtn = await $('[data-testid="provider-settings-btn"]');
		await providerBtn.waitForClickable({ timeout: 15_000 });
		await providerBtn.click();

		const keyInput = await $('[data-testid="alpaca-key-id-input"]');
		await keyInput.waitForExist({ timeout: 10_000 });
		await keyInput.setValue('PK_E2E_KEY');

		const secretInput = await $('[data-testid="alpaca-secret-key-input"]');
		await secretInput.setValue('E2E_SECRET');

		const saveBtn = await $('[data-testid="provider-save-btn"]');
		await saveBtn.click();

		const feedback = await $('[data-testid="provider-settings-feedback"]');
		await feedback.waitForExist({ timeout: 15_000 });
		assert.match(await feedback.getText(), /saved and applied/i);

		// Close the Provider Settings modal via Escape
		await browser.keys('Escape');
		await browser.waitUntil(async () => !(await saveBtn.isExisting()), {
			timeout: 10_000,
			timeoutMsg: 'Expected Provider Settings modal to close after Escape'
		});

		// Switch to NASDAQ:AAPL via Instrument Switcher -> US Stocks tab
		const switcherTrigger = await $('[data-testid="instrument-switcher-trigger"]');
		await switcherTrigger.click();

		const stockTab = await $('[data-testid="market-tab-us_equity"]');
		await stockTab.waitForClickable({ timeout: 10_000 });
		await stockTab.click();

		const aaplOption = await $('button[data-testid="instrument-option"]*=AAPL');
		await aaplOption.waitForClickable({ timeout: 15_000 });
		await aaplOption.click();

		// Explicitly select 1D timeframe (in case previous spec left another timeframe active)
		const initial1dBtn = await $('button=1D');
		await initial1dBtn.waitForClickable({ timeout: 10_000 });
		await initial1dBtn.click();

		// Wait for AAPL 1D history AND confirmed delayed_sip dailyBars readiness
		let lastObserved = '';
		await browser.waitUntil(
			async () => {
				const inst = await chartPage.getAttribute('data-loaded-instrument');
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const status = await statusBadge.getAttribute('data-status');
				const count = await chartPage.getAttribute('data-candle-count');
				lastObserved = `inst=${inst} tf=${tf} status=${status} count=${count}`;
				return inst === 'NASDAQ:AAPL' && tf === '1D' && status === 'delayed';
			},
			{
				timeout: 20_000,
				timeoutMsg: `Expected NASDAQ:AAPL 1D to load and display Delayed status (last: ${lastObserved})`
			}
		);

		const wsState = await getAlpacaWsState(controlBaseUrl);
		assert.ok(
			wsState.dailyBars.includes('AAPL'),
			`Expected AAPL in confirmed dailyBars, got ${JSON.stringify(wsState)}`
		);

		// Push a live dailyBar for 2025-01-21 and verify 1D Forming Candle updates
		await pushAlpacaWsFrame(controlBaseUrl, [
			{
				T: 'd',
				S: 'AAPL',
				o: 192.0,
				h: 199.5,
				l: 191.0,
				c: 198.75,
				v: 240000,
				t: '2025-01-21T05:00:00Z'
			}
		]);

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 198.75,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live 1D AAPL Forming Candle close (198.75) to render'
			}
		);

		// Switch to 1W and verify live dailyBar aggregates into the NY-midnight weekly Forming Candle
		const tf1wBtn = await $('button=1W');
		await tf1wBtn.click();
		await browser.waitUntil(
			async () => {
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const status = await statusBadge.getAttribute('data-status');
				return tf === '1W' && status === 'delayed';
			},
			{ timeout: 15_000, timeoutMsg: 'Expected NASDAQ:AAPL 1W to load with Delayed status' }
		);

		await pushAlpacaWsFrame(controlBaseUrl, [
			{
				T: 'd',
				S: 'AAPL',
				o: 192.0,
				h: 201.2,
				l: 191.0,
				c: 200.5,
				v: 265000,
				t: '2025-01-21T05:00:00Z'
			}
		]);

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 200.5,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live 1W AAPL Forming Candle close (200.5) to render'
			}
		);

		// Switch to 1M and verify live dailyBar aggregates into the UTC monthly Forming Candle
		const tf1mBtn = await $('button=1M');
		await tf1mBtn.click();
		await browser.waitUntil(
			async () => {
				const tf = await chartPage.getAttribute('data-loaded-timeframe');
				const status = await statusBadge.getAttribute('data-status');
				return tf === '1M' && status === 'delayed';
			},
			{ timeout: 15_000, timeoutMsg: 'Expected NASDAQ:AAPL 1M to load with Delayed status' }
		);

		await pushAlpacaWsFrame(controlBaseUrl, [
			{
				T: 'd',
				S: 'AAPL',
				o: 192.0,
				h: 203.0,
				l: 191.0,
				c: 202.25,
				v: 290000,
				t: '2025-01-21T05:00:00Z'
			}
		]);

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 202.25,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live 1M AAPL Forming Candle close (202.25) to render'
			}
		);

		// Transition market clock to closed, re-apply feed (IEX) to force fresh clock check -> Market Closed & WS closed
		await setAlpacaClock(controlBaseUrl, {
			isOpen: false,
			error: false,
			nextOpenOffsetMs: 3_600_000,
			nextCloseOffsetMs: 3_600_000
		});

		await providerBtn.click();
		const iexBtn = await $('button=IEX');
		await iexBtn.waitForClickable({ timeout: 10_000 });
		await iexBtn.click();
		const saveFeedBtn = await $('[data-testid="provider-save-btn"]');
		await saveFeedBtn.click();

		const feedFeedback = await $('[data-testid="provider-settings-feedback"]');
		await feedFeedback.waitForExist({ timeout: 15_000 });
		assert.match(await feedFeedback.getText(), /saved and applied/i);
		await browser.keys('Escape');
		await browser.waitUntil(async () => !(await saveFeedBtn.isExisting()), {
			timeout: 10_000,
			timeoutMsg: 'Expected Provider Settings modal to close after updating feed'
		});

		await browser.waitUntil(
			async () => (await statusBadge.getAttribute('data-status')) === 'market_closed',
			{
				timeout: 15_000,
				timeoutMsg: 'Expected visible connection status badge to show Market Closed'
			}
		);

		const closedWsState = await getAlpacaWsState(controlBaseUrl);
		assert.equal(closedWsState.activeConnections, 0);

		// Restore market open and return to KRAKEN:BTC/USD 1D for clean shared-profile state
		await setAlpacaClock(controlBaseUrl, {
			isOpen: true,
			error: false,
			nextOpenOffsetMs: 3_600_000,
			nextCloseOffsetMs: 3_600_000
		});
		await switcherTrigger.click();
		const cryptoTab = await $('[data-testid="market-tab-crypto"]');
		await cryptoTab.waitForClickable({ timeout: 10_000 });
		await cryptoTab.click();
		const btcOption = await $('button[data-testid="instrument-option"]*=BTC/USD');
		await btcOption.waitForClickable({ timeout: 10_000 });
		await btcOption.click();
		const tf1dBtn = await $('button=1D');
		await tf1dBtn.click();
		await browser.waitUntil(
			async () =>
				(await chartPage.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD' &&
				(await chartPage.getAttribute('data-loaded-timeframe')) === '1D',
			{ timeout: 15_000, timeoutMsg: 'Expected return to KRAKEN:BTC/USD 1D' }
		);
		// Allow debounced preferences save to flush KRAKEN:BTC/USD 1D before spec teardown
		await browser.pause(600);
	});
});
