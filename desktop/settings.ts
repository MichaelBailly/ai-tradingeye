import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DESKTOP_PREFERENCES as defaults } from '#lib/preferences/desktop.ts';
import {
	ALPACA_DATA_FEEDS,
	type AlpacaDataFeed,
	type ProviderConfigurationInput,
	type DesktopPreferences
} from '#lib/ipc/types.ts';
import { DesktopIpcError, isRecord } from '#lib/ipc/client.ts';
import { isValidChartSelection, parseResolvedExpression } from '#lib/expressions/index.ts';
import { OKX_REGIONS, type OkxRegion, isAlpacaStock, isTimeframe } from '#lib/types/market.ts';
import { normalizeChartAppearance } from '#lib/chart/appearance.ts';
import { isValidAppliedRsiSettings } from '#lib/indicators/appliedSettings.ts';
import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';
import { isValidRsiPaneHeight } from '#lib/chart/rsiPaneHeight.ts';
import {
	validateFibonacciRetracementStyle,
	validateHorizontalLineStyle,
	validateRectangleStyle,
	validateRayStyle
} from '#lib/types/drawings.ts';
import { transaction } from './database.ts';

function preferences(raw: unknown) {
	if (
		!isRecord(raw) ||
		typeof raw.instrument !== 'string' ||
		!isValidChartSelection(raw.instrument) ||
		typeof raw.timeframe !== 'string' ||
		!isTimeframe(raw.timeframe)
	)
		throw new DesktopIpcError('invalid_input', 'Invalid preferences.');
	function merge(base: unknown, value: unknown): unknown {
		if (isRecord(base))
			return Object.fromEntries(
				Object.entries(base).map(([key, v]) => [
					key,
					merge(v, isRecord(value) ? value[key] : undefined)
				])
			);
		if (Array.isArray(base)) return Array.isArray(value) ? value : base;
		return typeof value === typeof base ? value : base;
	}
	const prefs = merge(defaults, raw) as DesktopPreferences;
	const { rsi, bollinger } = prefs.indicatorPreferences;
	const rectangle = validateRectangleStyle(prefs.drawingDefaults.rectangle);
	const ray = validateRayStyle(prefs.drawingDefaults.ray);
	const horizontalLine = validateHorizontalLineStyle(prefs.drawingDefaults.horizontalLine);
	const fibonacci = validateFibonacciRetracementStyle(prefs.drawingDefaults.fibonacciRetracement);
	if (
		!rectangle.ok ||
		!ray.ok ||
		!horizontalLine.ok ||
		!fibonacci.ok ||
		!isValidAppliedRsiSettings(rsi) ||
		!isValidBollingerLength(bollinger.length) ||
		!isValidBollingerMultiplier(bollinger.multiplier) ||
		!isValidRsiPaneHeight(prefs.rsiPaneHeight) ||
		!['local', 'utc'].includes(prefs.timezone) ||
		!['linear', 'log'].includes(prefs.priceScale.mode) ||
		!['weak', 'strong'].includes(prefs.magnetMode.strength)
	)
		throw new DesktopIpcError('invalid_input', 'Invalid chart settings.');
	const resolvedExpression = parseResolvedExpression(raw.instrument);
	return {
		...prefs,
		instrument: resolvedExpression ? resolvedExpression.canonical : prefs.instrument,
		appSkin: {
			nightDrive: isRecord(raw.appSkin) && raw.appSkin.nightDrive === true,
			animateEffects:
				isRecord(raw.appSkin) && typeof raw.appSkin.animateEffects === 'boolean'
					? raw.appSkin.animateEffects
					: null
		},
		chartAppearance: normalizeChartAppearance(prefs.chartAppearance),
		drawingDefaults: {
			rectangle: rectangle.value,
			ray: ray.value,
			horizontalLine: horizontalLine.value,
			fibonacciRetracement: fibonacci.value
		}
	};
}
export function loadPreferences(file: string) {
	if (existsSync(file)) {
		try {
			const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
			if (isRecord(saved) && saved.version === 1)
				return { preferences: preferences(saved.preferences), warning: null };
		} catch {
			/* Leave the unreadable file intact. */
		}
		return { preferences: defaults, warning: 'Could not read saved preferences. Using defaults.' };
	}
	return { preferences: defaults, warning: null };
}
export function savePreferences(file: string, input: unknown) {
	writeFileSync(file + '.tmp', JSON.stringify({ version: 1, preferences: preferences(input) }), {
		mode: 0o600
	});
	renameSync(file + '.tmp', file);
}

export function providers(db: DatabaseSync, request: typeof fetch) {
	function read() {
		const row = db.prepare("SELECT * FROM provider_settings WHERE provider='alpaca'").get();
		return {
			feed: (row?.feed ?? 'delayed_sip') as AlpacaDataFeed,
			paper: row?.paper !== 0,
			keyId: String(row?.key_id ?? ''),
			secretKey: String(row?.secret_key ?? '')
		};
	}
	function settings() {
		const value = read();
		return value.keyId && value.secretKey ? value : null;
	}
	function okxRegion(): OkxRegion {
		const region =
			db.prepare('SELECT region FROM okx_settings WHERE id=1').get()?.region ?? 'global';
		if (!OKX_REGIONS.includes(region as OkxRegion)) throw Error('Invalid stored OKX Region');
		return region as OkxRegion;
	}
	function setOkxRegion(region: OkxRegion) {
		if (!OKX_REGIONS.includes(region))
			throw new DesktopIpcError('invalid_input', 'Invalid OKX Region.');
		db.prepare('INSERT OR REPLACE INTO okx_settings(id,region) VALUES(1,?)').run(region);
	}
	function publicSettings() {
		const { feed, paper, keyId, secretKey } = read();
		return {
			okxRegion: okxRegion(),
			alpaca: { feed, paper, configured: Boolean(keyId && secretKey) }
		};
	}
	async function apply(input: ProviderConfigurationInput, test: boolean) {
		const { feed, paper } = input;
		const { keyId, secretKey } = input.credentials ?? read();
		if (
			!ALPACA_DATA_FEEDS.includes(feed) ||
			typeof paper !== 'boolean' ||
			typeof keyId !== 'string' ||
			typeof secretKey !== 'string' ||
			!keyId.trim() ||
			!secretKey.trim()
		)
			throw new DesktopIpcError('invalid_input', 'Enter both Alpaca credentials.');
		const headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secretKey };
		const query = new URLSearchParams({
			symbols: 'AAPL',
			timeframe: '1Day',
			limit: '1',
			feed: feed === 'delayed_sip' ? 'sip' : feed
		});
		if (feed === 'delayed_sip') query.set('end', new Date(Date.now() - 16 * 60000).toISOString());
		const account = paper ? 'paper-api' : 'api';
		for (const url of [
			'https://' + account + '.alpaca.markets/v2/account',
			'https://data.alpaca.markets/v2/stocks/bars?' + query.toString()
		]) {
			const response = await request(url, {
				headers,
				signal: AbortSignal.timeout(15000),
				redirect: 'error'
			}).catch(() => {
				throw new DesktopIpcError('provider_unavailable', 'Alpaca is unavailable.');
			});
			await response.body?.cancel();
			if (response.status === 401 || (!response.ok && url.endsWith('account')))
				throw new DesktopIpcError(
					'provider_authentication_failed',
					'Alpaca authentication failed.'
				);
			if (!response.ok)
				throw new DesktopIpcError(
					'provider_feed_access_denied',
					'Cannot access Alpaca ' + feed + ' feed.'
				);
		}
		if (test) return { valid: true };
		transaction(db, () => {
			if (read().feed !== feed) {
				const remove = db.prepare('DELETE FROM candles WHERE instrument = ?');
				for (const { instrument } of db.prepare('SELECT DISTINCT instrument FROM candles').all()) {
					if (typeof instrument === 'string' && isAlpacaStock(instrument)) remove.run(instrument);
				}
			}
			db.prepare("INSERT OR REPLACE INTO provider_settings VALUES('alpaca',?,?,?,?,?)").run(
				keyId,
				secretKey,
				feed,
				Number(paper),
				Date.now()
			);
		});
		return publicSettings();
	}
	function clear() {
		db.prepare(
			"UPDATE provider_settings SET key_id=NULL,secret_key=NULL,updated_at=? WHERE provider='alpaca'"
		).run(Date.now());
		return publicSettings();
	}
	return { okxRegion, setOkxRegion, settings, publicSettings, apply, clear };
}
