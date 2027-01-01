export const TIMEFRAMES = ['1H', '4H', '1D', '1W', '1M'] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

export type NativeKrakenTimeframe = Exclude<Timeframe, '1M'>;

export const DATA_PROVIDERS = ['kraken', 'okx', 'alpaca'] as const;

export type DataProvider = (typeof DATA_PROVIDERS)[number];
export const OKX_REGIONS = ['global', 'eea', 'us'] as const;
export type OkxRegion = (typeof OKX_REGIONS)[number];

export const ASSET_CLASSES = ['crypto', 'us_equity'] as const;

export type AssetClass = (typeof ASSET_CLASSES)[number];

export type Exchange = string;

export const DEFAULT_INSTRUMENT = 'KRAKEN:BTC/USD';
export const DEFAULT_TIMEFRAME: Timeframe = '1D';
export const ALPACA_UNCONFIGURED_HINT = 'Configure Alpaca in Provider Settings to enable US Stocks';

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

const VALID_EXCHANGE_PATTERN = /^[A-Z0-9]+$/;
const VALID_SYMBOL_PATTERN = /^(?:[A-Z0-9]+\/[A-Z0-9]+|[A-Z0-9]+(?:\.[A-Z0-9]+)*)$/;

export function isTimeframe(value: string): value is Timeframe {
	return (TIMEFRAMES as readonly string[]).includes(value);
}

export interface ParsedInstrumentId {
	id: string;
	exchange: Exchange;
	symbol: string;
}

export function normalizeInstrumentParam(raw: string): string {
	const trimmed = raw.trim().toUpperCase();
	const colonIndex = trimmed.indexOf(':');
	if (colonIndex < 0) return trimmed;

	const exchange = trimmed.slice(0, colonIndex);
	const rawSymbol = trimmed.slice(colonIndex + 1);
	const symbol = rawSymbol.includes('/')
		? rawSymbol
		: rawSymbol.includes('-')
			? rawSymbol.replace('-', '/')
			: rawSymbol;

	return `${exchange}:${symbol}`;
}

export function parseInstrumentId(raw: string): ParsedInstrumentId | null {
	const normalized = normalizeInstrumentParam(raw);
	const parts = normalized.split(':');
	if (parts.length !== 2) return null;

	const [exchange, symbol] = parts;
	if (!VALID_EXCHANGE_PATTERN.test(exchange) || !VALID_SYMBOL_PATTERN.test(symbol)) {
		return null;
	}

	return {
		id: `${exchange}:${symbol}`,
		exchange,
		symbol
	};
}

export const ALPACA_US_EQUITY_EXCHANGES = [
	'NASDAQ',
	'NYSE',
	'ARCA',
	'BATS',
	'AMEX',
	'NYSEARCA',
	'IEX',
	'OTC'
] as const;

const ALPACA_EXCHANGE_SET = new Set<string>(ALPACA_US_EQUITY_EXCHANGES);

export function isAlpacaStock(instrument: string): boolean {
	const parsed = parseInstrumentId(instrument);
	return !!parsed && !parsed.symbol.includes('/') && ALPACA_EXCHANGE_SET.has(parsed.exchange);
}

export function providerOwnsInstrument(provider: DataProvider, instrument: string): boolean {
	if (provider === 'alpaca') return isAlpacaStock(instrument);
	const parsed = parseInstrumentId(instrument);
	if (provider === 'kraken') return parsed?.exchange === 'KRAKEN';
	return parsed?.exchange === 'OKX' && parsed.symbol.includes('/');
}

export function isValidInstrumentId(raw: string): boolean {
	return parseInstrumentId(raw) !== null;
}

export function formatInstrumentForUrl(instrument: string): string {
	return normalizeInstrumentParam(instrument).replace('/', '-');
}

/**
 * Returns the UTC calendar-month bucket start (`YYYY-MM-01T00:00:00Z`) in Unix seconds.
 */
export function getUtcMonthStartSeconds(openTimeSeconds: number): number {
	const date = new Date(openTimeSeconds * 1000);
	return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

/** Monday 00:00 UTC containing the supplied Unix timestamp. */
export function getUtcWeekStartSeconds(openTimeSeconds: number): number {
	// The Unix epoch was Thursday, three days after Monday.
	return Math.floor((openTimeSeconds + 3 * 86400) / 604800) * 604800 - 3 * 86400;
}

export interface Instrument {
	/** Canonical exchange-qualified key: `<EXCHANGE>:<SYMBOL>`, e.g. `KRAKEN:BTC/USD`, `NASDAQ:AAPL` */
	id: string;
	provider: DataProvider;
	assetClass: AssetClass;
	exchange: Exchange;
	/** Trading symbol: crypto Pair (`BTC/USD`) or equity Ticker (`AAPL`, `BRK.B`) */
	symbol: string;
	/** Human-readable display/company name (e.g. `BTC/USD` or `Apple Inc.`) */
	displayName: string;
	/** Crypto base asset (null for equities) */
	base: string | null;
	/** Crypto quote asset (null for equities) */
	quote: string | null;
	/** Provider-native REST/WebSocket wire symbol (e.g. `BTC/USD` for Kraken, `AAPL` for Alpaca) */
	wireSymbol: string;
	tickSize?: string;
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
	/** Present when a Chart Expression calculation is undefined for this period (e.g. denominator range includes zero). */
	gapReason?: string;
}

export function isGapCandle(candle: Candle | null | undefined): boolean {
	return Boolean(
		candle &&
			(candle.gapReason !== undefined ||
				!Number.isFinite(candle.open) ||
				!Number.isFinite(candle.high) ||
				!Number.isFinite(candle.low) ||
				!Number.isFinite(candle.close))
	);
}

export interface CandlesResponse {
	priceDecimals?: number;
	volumeDecimals?: number;
	instrument: string;
	timeframe: Timeframe;
	candles: Candle[];
	stale: boolean;
	error?: string;
}

export interface ProviderAvailability {
	stale?: boolean;
	available: boolean;
	reason?: string;
}

export type ProviderCatalogMetadata = Partial<Record<DataProvider, ProviderAvailability>>;

export interface InstrumentsResponse {
	instruments: Instrument[];
	stale: boolean;
	syncedAt: number | null;
	providers?: ProviderCatalogMetadata;
	error?: string;
}

export const CONNECTION_STATUSES = [
	'live',
	'delayed',
	'market_closed',
	'reconnecting',
	'stale'
] as const;

export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export function isConnectionStatus(value: unknown): value is ConnectionStatus {
	return typeof value === 'string' && (CONNECTION_STATUSES as readonly string[]).includes(value);
}
