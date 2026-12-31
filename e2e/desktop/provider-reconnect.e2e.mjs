import { setOkxMode } from './okxControl.mjs';
import { $, browser } from './driver.mjs';
import assert from 'node:assert/strict';
import process from 'node:process';

async function getAlpacaWsState(controlBaseUrl) {
	const res = await fetch(`${controlBaseUrl}/alpaca/ws/state`);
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

async function setAlpacaControlConfig(controlBaseUrl, config) {
	const res = await fetch(`${controlBaseUrl}/alpaca/config`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(config)
	});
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

console.log(
	'retains working config on validation failure, clears cache and reconnects on feed change, and retains cached Candles on clear'
);
{
	const controlBaseUrl = process.env.TRADINGEYE_E2E_CONTROL_URL;
	assert.ok(controlBaseUrl, 'Expected TRADINGEYE_E2E_CONTROL_URL to be set');

	try {
		await setAlpacaClock(controlBaseUrl, {
			isOpen: true,
			error: false,
			nextOpenOffsetMs: 3_600_000,
			nextCloseOffsetMs: 3_600_000
		});
		await setAlpacaControlConfig(controlBaseUrl, {
			rejectFeeds: ['sip'],
			rejectKeys: ['PK_BAD_SECRET_KEY'],
			iexCloseOverride: 215.5
		});

		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });
		const statusBadge = await $('[data-testid="connection-status"]');
		await statusBadge.waitForExist({ timeout: 20_000 });

		await setOkxMode('hold');
		// Ensure Alpaca is configured with delayed_sip and Paper mode
		const settingsBtn = await $('[data-testid="settings-btn"]');
		await settingsBtn.waitForClickable({ timeout: 15_000 });
		await settingsBtn.click();
		const dataProvidersTab = await $('button=Data Providers');
		await dataProvidersTab.waitForClickable({ timeout: 10_000 });
		await dataProvidersTab.click();

		const keyInput = await $('[data-testid="alpaca-key-id-input"]');
		await keyInput.waitForExist({ timeout: 10_000 });
		await keyInput.setValue('PK_RECONNECT_1');
		const secretInput = await $('[data-testid="alpaca-secret-key-input"]');
		await secretInput.setValue('SK_RECONNECT_1');
		await (await $('[data-testid="alpaca-feed-delayed_sip"]')).click();
		await (await $('[data-testid="provider-save-btn"]')).click();

		const feedback = await $('[data-testid="provider-settings-feedback"]');
		await feedback.waitForExist({ timeout: 15_000 });
		assert.match(await feedback.getText(), /saved and applied/i);
		await browser.keys('Escape');

		// Switch to NASDAQ:AAPL 1D and wait for Delayed live stream
		await (await $('[data-testid="instrument-switcher-trigger"]')).click();
		const stockTab = await $('[data-testid="market-tab-us_equity"]');
		await stockTab.waitForClickable({ timeout: 10_000 });
		await stockTab.click();
		const aaplOption = await $('button[data-testid="instrument-option"]*=AAPL');
		await aaplOption.waitForClickable({ timeout: 15_000 });
		await setOkxMode('offline');
		const warning = $('[data-testid="catalog-error"]');
		await warning.waitForExist();
		assert.match(await warning.getText(), /OKX/);
		await aaplOption.click();
		await setOkxMode('online');
		await (await $('button=1D')).click();

		await browser.waitUntil(
			async () =>
				(await chartPage.getAttribute('data-loaded-instrument')) === 'NASDAQ:AAPL' &&
				(await chartPage.getAttribute('data-loaded-timeframe')) === '1D' &&
				(await statusBadge.getAttribute('data-status')) === 'delayed',
			{
				timeout: 20_000,
				timeoutMsg: 'Expected NASDAQ:AAPL 1D to stream on delayed_sip'
			}
		);

		// 1. Validation failure (denied SIP feed) must expose visible error without leaking secrets
		// and retain the working delayed_sip configuration.
		await settingsBtn.click();
		await (await $('button=Data Providers')).click();
		await (await $('[data-testid="alpaca-feed-sip"]')).click();
		await (await $('[data-testid="provider-save-btn"]')).click();
		await browser.waitUntil(
			async () => {
				const el = await $('[data-testid="provider-settings-feedback"]');
				if (!(await el.isExisting())) return false;
				return (await el.getAttribute('data-feedback-kind')) === 'error';
			},
			{ timeout: 15_000, timeoutMsg: 'Expected SIP feed validation error' }
		);
		const sipErrText = await (await $('[data-testid="provider-settings-feedback"]')).getText();
		assert.match(sipErrText, /sip/i);
		assert.doesNotMatch(sipErrText, /PK_RECONNECT_1|SK_RECONNECT_1/);

		// Also verify invalid replacement key error never leaks credentials
		await (await $('[data-testid="alpaca-key-id-input"]')).setValue('PK_BAD_SECRET_KEY');
		await (await $('[data-testid="alpaca-secret-key-input"]')).setValue('SK_BAD_SECRET_VALUE');
		await (await $('[data-testid="alpaca-feed-iex"]')).click();
		await (await $('[data-testid="provider-save-btn"]')).click();
		await browser.waitUntil(
			async () => {
				const el = await $('[data-testid="provider-settings-feedback"]');
				if (!(await el.isExisting())) return false;
				return (await el.getAttribute('data-feedback-kind')) === 'error';
			},
			{ timeout: 15_000, timeoutMsg: 'Expected invalid key authentication error' }
		);
		const authErrText = await (await $('[data-testid="provider-settings-feedback"]')).getText();
		assert.match(authErrText, /authentication failed/i);
		assert.doesNotMatch(authErrText, /PK_BAD_SECRET_KEY|SK_BAD_SECRET_VALUE/);

		// 2. Apply valid feed change (delayed_sip -> iex) with retained saved credentials:
		// clears old Alpaca candle cache, reloads iex history (215.5), and reconnects WS on /iex (Live).
		await (await $('[data-testid="alpaca-key-id-input"]')).setValue('');
		await (await $('[data-testid="alpaca-secret-key-input"]')).setValue('');
		const beforeFeedChange = await getAlpacaWsState(controlBaseUrl);
		await (await $('[data-testid="provider-save-btn"]')).click();
		await browser.waitUntil(
			async () => {
				const el = await $('[data-testid="provider-settings-feedback"]');
				if (!(await el.isExisting())) return false;
				return (await el.getAttribute('data-feedback-kind')) === 'success';
			},
			{ timeout: 15_000, timeoutMsg: 'Expected IEX feed change to succeed' }
		);
		await browser.keys('Escape');

		await browser.waitUntil(
			async () => {
				const wsState = await getAlpacaWsState(controlBaseUrl);
				const close = Number(await chartPage.getAttribute('data-latest-close'));
				const status = await statusBadge.getAttribute('data-status');
				return (
					wsState.connections > beforeFeedChange.connections &&
					wsState.feeds.at(-1) === 'iex' &&
					close === 215.5 &&
					status === 'live'
				);
			},
			{
				timeout: 20_000,
				timeoutMsg: 'Expected feed change to reload IEX history (215.5) and reconnect Live on iex'
			}
		);

		// Confirm live bar arrives on the new IEX connection
		await pushAlpacaWsFrame(controlBaseUrl, [
			{
				T: 'd',
				S: 'AAPL',
				o: 212.0,
				h: 221.0,
				l: 211.0,
				c: 219.25,
				v: 310000,
				t: '2025-01-21T05:00:00Z'
			}
		]);
		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-latest-close')) === 219.25,
			{
				timeout: 15_000,
				timeoutMsg: 'Expected live IEX Forming Candle close (219.25) to render'
			}
		);

		// 3. Clear credentials -> disconnects Alpaca WS, retains selected Stock + cached Candles,
		// and surfaces "Configure Alpaca to continue" banner.
		await settingsBtn.click();
		await (await $('button=Data Providers')).click();
		const clearBtn = await $('[data-testid="provider-clear-btn"]');
		await clearBtn.waitForClickable({ timeout: 10_000 });
		await clearBtn.click();
		const confirmClearBtn = await $('[data-testid="provider-clear-confirm-btn"]');
		await confirmClearBtn.waitForClickable({ timeout: 10_000 });
		await confirmClearBtn.click();
		await browser.waitUntil(
			async () => {
				const el = await $('[data-testid="provider-settings-feedback"]');
				if (!(await el.isExisting())) return false;
				return /cleared/i.test(await el.getText());
			},
			{ timeout: 15_000, timeoutMsg: 'Expected credential clear confirmation feedback' }
		);
		await browser.keys('Escape');

		await browser.waitUntil(
			async () => {
				const wsState = await getAlpacaWsState(controlBaseUrl);
				const banner = await $('[data-testid="alpaca-unconfigured-banner"]');
				const configureBtn = await $('[data-testid="configure-alpaca-to-continue-btn"]');
				return (
					wsState.activeConnections === 0 &&
					(await chartPage.getAttribute('data-loaded-instrument')) === 'NASDAQ:AAPL' &&
					Number(await chartPage.getAttribute('data-candle-count')) > 0 &&
					(await banner.isExisting()) &&
					(await configureBtn.isExisting())
				);
			},
			{
				timeout: 15_000,
				timeoutMsg:
					'Expected Clear to disconnect Alpaca WS while retaining NASDAQ:AAPL cached Candles and Configure Alpaca action'
			}
		);

		// 4. Switch back to Kraken BTC/USD 1D -> Kraken remains healthy and live
		const switchKrakenBtn = await $('[data-testid="switch-to-kraken-btn"]');
		await switchKrakenBtn.waitForClickable({ timeout: 10_000 });
		await switchKrakenBtn.click();
		await browser.waitUntil(
			async () =>
				(await chartPage.getAttribute('data-loaded-instrument')) === 'KRAKEN:BTC/USD' &&
				(await statusBadge.getAttribute('data-status')) === 'live',
			{
				timeout: 20_000,
				timeoutMsg: 'Expected Kraken BTC/USD 1D to remain live after Alpaca clear'
			}
		);

		// Editing Alpaca while a Pair is active must leave its live stream intact.
		const krakenState = async () => (await fetch(`${controlBaseUrl}/ws/state`)).json();
		const before = await krakenState();
		await settingsBtn.click();
		await dataProvidersTab.click();
		await keyInput.setValue('PK_RECONNECT_2');
		await secretInput.setValue('SK_RECONNECT_2');
		await (await $('[data-testid="alpaca-feed-delayed_sip"]')).click();
		await (await $('[data-testid="provider-save-btn"]')).click();
		await feedback.waitForExist({ timeout: 15_000 });
		assert.match(await feedback.getText(), /saved and applied/i);
		await clearBtn.click();
		await confirmClearBtn.click();
		await browser.waitUntil(
			async () => (await feedback.isExisting()) && /cleared/i.test(await feedback.getText()),
			{ timeout: 15_000 }
		);
		await browser.keys('Escape');

		const after = await krakenState();
		assert.equal(after.connections, before.connections);
		assert.deepEqual(after.subscriptions, before.subscriptions);
		assert.deepEqual(after.unsubscriptions, before.unsubscriptions);
		assert.equal(await chartPage.getAttribute('data-selected-instrument'), 'KRAKEN:BTC/USD');
		assert.equal(await statusBadge.getAttribute('data-status'), 'live');
		assert.ok(Number(await chartPage.getAttribute('data-candle-count')) > 0);
		assert.equal(
			await (await $('[data-testid="configure-alpaca-to-continue-btn"]')).isExisting(),
			false
		);
	} finally {
		await setOkxMode('online');
		await setAlpacaControlConfig(controlBaseUrl, {
			rejectFeeds: [],
			rejectKeys: [],
			iexCloseOverride: null
		});
	}
}
