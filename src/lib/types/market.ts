export const TIMEFRAMES = ['1H', '4H', '1D', '1W', '1M'] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

export type NativeKrakenTimeframe = Exclude<Timeframe, '1M'>;

export const DEFAULT_PAIR = 'BTC/USD';
export const DEFAULT_TIMEFRAME: Timeframe = '1D';

export const TIMEFRAME_SECONDS: Record<NativeKrakenTimeframe, number> = {
	'1H': 3600,
	'4H': 14400,
	'1D': 86400,
	'1W': 604800
};

export const KRAKEN_INTERVAL_MINUTES: Record<NativeKrakenTimeframe, number> = {
	'1H': 60,
	'4H': 240,
	'1D': 1440,
	'1W': 10080
};

export function isTimeframe(value: string): value is Timeframe {
	return (TIMEFRAMES as readonly string[]).includes(value);
}

export function normalizePairParam(raw: string): string {
	const trimmed = raw.trim().toUpperCase();
	if (trimmed.includes('/')) return trimmed;
	if (trimmed.includes('-')) return trimmed.replace('-', '/');
	return trimmed;
}

export function formatPairForUrl(pair: string): string {
	return normalizePairParam(pair).replace('/', '-');
}

/**
 * Returns the UTC calendar-month bucket start (`YYYY-MM-01T00:00:00Z`) in Unix seconds.
 */
export function getUtcMonthStartSeconds(openTimeSeconds: number): number {
	const date = new Date(openTimeSeconds * 1000);
	return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

export interface Pair {
	id: string;
	displayName: string;
	base: string;
	quote: string;
	wsSymbol: string;
	priceDecimals: number;
	volumeDecimals: number;
}

export interface Candle {
	/** UTC bucket open time in Unix seconds */
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
	/** True for closed Candles; false for the active Forming Candle */
	isClosed: boolean;
}

export interface CandlesResponse {
	pair: string;
	timeframe: Timeframe;
	candles: Candle[];
	stale: boolean;
	error?: string;
}

export interface PairsResponse {
	pairs: Pair[];
	stale: boolean;
	syncedAt: number | null;
	error?: string;
}

export type ConnectionStatus = 'live' | 'reconnecting' | 'stale';
