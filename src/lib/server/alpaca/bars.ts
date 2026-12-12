import type { FetchFn } from '#lib/server/kraken/client.ts';
import type { Candle, Timeframe } from '#lib/types/market.ts';
import { fetchAlpacaJson } from './client';
import type { AlpacaConfig, AlpacaDataFeed } from './config';

export const ALPACA_TIMEFRAME_MAP: Record<Timeframe, string> = {
	'1H': '1Hour',
	'4H': '4Hour',
	'1D': '1Day',
	'1W': '1Week',
	'1M': '1Month'
};

const DAY_MS = 86_400 * 1000;

/**
 * Bounded initial lookbacks per Timeframe:
 * ~90 trading days (130 calendar days) for 1H, ~1y for 4H, ~5y for 1D, ~10y for 1W/1M.
 */
const INITIAL_LOOKBACK_MS: Record<Timeframe, number> = {
	'1H': 130 * DAY_MS,
	'4H': 365 * DAY_MS,
	'1D': 5 * 365 * DAY_MS,
	'1W': 10 * 365 * DAY_MS,
	'1M': 10 * 365 * DAY_MS
};

/** 16-minute safety margin behind Alpaca's 15-minute delayed_sip boundary. */
const DELAYED_SIP_SAFETY_MARGIN_MS = 16 * 60 * 1000;
const MAX_BARS_PAGES = 50;

const RTH_OPEN_MINUTES = 9 * 60 + 30; // 09:30 America/New_York
const RTH_CLOSE_MINUTES = 16 * 60; // 16:00 America/New_York
const WEEKDAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);

const NY_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/New_York',
	weekday: 'short',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23'
});

function isWithinUsRegularTradingHours(openTimeSeconds: number, timeframe: Timeframe): boolean {
	if (timeframe !== '1H' && timeframe !== '4H') return true;

	const durationMinutes = timeframe === '1H' ? 60 : 240;
	const parts = NY_TIME_FORMATTER.formatToParts(new Date(openTimeSeconds * 1000));
	let weekday = '';
	let hour = 0;
	let minute = 0;
	for (const part of parts) {
		if (part.type === 'weekday') weekday = part.value;
		else if (part.type === 'hour') hour = Number(part.value) % 24;
		else if (part.type === 'minute') minute = Number(part.value);
	}

	if (!WEEKDAYS.has(weekday)) return false;

	const startMinutes = hour * 60 + minute;
	const endMinutes = startMinutes + durationMinutes;
	return endMinutes > RTH_OPEN_MINUTES && startMinutes < RTH_CLOSE_MINUTES;
}

interface AlpacaRawBar {
	t: string;
	o: number;
	h: number;
	l: number;
	c: number;
	v: number;
}

interface AlpacaBarsPayload {
	bars?: Record<string, AlpacaRawBar[]>;
	next_page_token?: string | null;
}

export interface FetchAlpacaBarsParams {
	config: AlpacaConfig;
	symbol: string;
	timeframe: Timeframe;
	since?: number;
	fetch?: FetchFn;
	now?: () => number;
}

function resolveRestFeed(dataFeed: AlpacaDataFeed): 'sip' | 'iex' {
	return dataFeed === 'iex' ? 'iex' : 'sip';
}

function getBarCloseTimeMs(openTimeSeconds: number, timeframe: Timeframe): number {
	switch (timeframe) {
		case '1H':
			return (openTimeSeconds + 3600) * 1000;
		case '4H':
			return (openTimeSeconds + 14400) * 1000;
		case '1D':
			return (openTimeSeconds + 86400) * 1000;
		case '1W':
			return (openTimeSeconds + 7 * 86400) * 1000;
		case '1M': {
			const date = new Date(openTimeSeconds * 1000);
			return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
		}
	}
}

export async function fetchAlpacaBars(
	params: FetchAlpacaBarsParams
): Promise<{ candles: Candle[] }> {
	const { config, symbol, timeframe, since, fetch: fetchImpl, now = () => Date.now() } = params;
	const nowMs = now();
	const endMs =
		config.dataFeed === 'delayed_sip' ? nowMs - DELAYED_SIP_SAFETY_MARGIN_MS : nowMs;
	const startMs =
		since !== undefined
			? Math.min(since * 1000, endMs)
			: endMs - INITIAL_LOOKBACK_MS[timeframe];

	const candles: Candle[] = [];
	let pageToken: string | null = null;
	let pageCount = 0;

	do {
		const url = new URL('/v2/stocks/bars', config.dataBaseUrl);
		url.searchParams.set('symbols', symbol);
		url.searchParams.set('timeframe', ALPACA_TIMEFRAME_MAP[timeframe]);
		url.searchParams.set('adjustment', 'split');
		url.searchParams.set('feed', resolveRestFeed(config.dataFeed));
		url.searchParams.set('sort', 'asc');
		url.searchParams.set('limit', '10000');
		url.searchParams.set('start', new Date(startMs).toISOString());
		url.searchParams.set('end', new Date(endMs).toISOString());
		if (pageToken) {
			url.searchParams.set('page_token', pageToken);
		}

		const payload = await fetchAlpacaJson<AlpacaBarsPayload>(
			url.toString(),
			config,
			'bars',
			fetchImpl
		);
		const rawBars = payload.bars?.[symbol] ?? [];

		for (const bar of rawBars) {
			const openTime = Math.floor(Date.parse(bar.t) / 1000);
			if (!Number.isFinite(openTime)) continue;
			if (!isWithinUsRegularTradingHours(openTime, timeframe)) continue;
			candles.push({
				openTime,
				open: bar.o,
				high: bar.h,
				low: bar.l,
				close: bar.c,
				volume: bar.v,
				isClosed: getBarCloseTimeMs(openTime, timeframe) <= endMs
			});
		}

		pageToken = payload.next_page_token ?? null;
		pageCount += 1;
	} while (pageToken && pageCount < MAX_BARS_PAGES);

	return { candles };
}
