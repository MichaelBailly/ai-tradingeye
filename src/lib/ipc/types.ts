import type { MagnetMode } from '#lib/chart/magnet.ts';
import type { ChartAppearance } from '#lib/chart/appearance.ts';
import type {
	BollingerPreferences,
	PriceScalePreferences,
	RsiPreferences
} from '#lib/chart/preferences.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type { FibonacciRetracementStyle, RayStyle, RectangleStyle } from '#lib/types/drawings.ts';
import type { ConnectionStatus, Timeframe } from '#lib/types/market.ts';

export const IPC_ERROR_CODES = [
	'invalid_input',
	'not_found',
	'template_name_conflict',
	'template_revision_conflict',
	'provider_unavailable',
	'provider_failure',
	'provider_authentication_failed',
	'provider_feed_access_denied',
	'storage_failure',
	'subscription_superseded',
	'internal'
] as const;

export type IpcErrorCode = (typeof IPC_ERROR_CODES)[number];

export interface IpcError {
	code: IpcErrorCode;
	message: string;
}

export type StartupState = { state: 'initializing' } | { state: 'ready' };

export interface IndicatorPreferences {
	rsi: Required<RsiPreferences>;
	bollinger: BollingerPreferences;
}

export interface DrawingDefaults {
	rectangle: RectangleStyle;
	fibonacciRetracement: FibonacciRetracementStyle;
	ray: RayStyle;
}

export interface DesktopPreferences {
	lockAllDrawings: boolean;
	magnetMode: MagnetMode;
	instrument: string;
	timeframe: Timeframe;
	chartAppearance: ChartAppearance;
	indicatorPreferences: IndicatorPreferences;
	rsiPaneHeight: number;
	priceScale: PriceScalePreferences;
	timezone: TimezoneMode;
	drawingDefaults: DrawingDefaults;
}

export interface LoadPreferencesResult {
	preferences: DesktopPreferences;
	warning: string | null;
}

export const ALPACA_DATA_FEEDS = ['delayed_sip', 'sip', 'iex'] as const;

export type AlpacaDataFeed = (typeof ALPACA_DATA_FEEDS)[number];

export interface AlpacaProviderConfiguration {
	configured: boolean;
	feed: AlpacaDataFeed;
	paper: boolean;
}

export interface ProviderConfiguration {
	alpaca: AlpacaProviderConfiguration;
}

export interface AlpacaCredentialsInput {
	keyId: string;
	secretKey: string;
}

export interface ProviderConfigurationInput {
	credentials: AlpacaCredentialsInput | null;
	feed: AlpacaDataFeed;
	paper: boolean;
}

export interface TestProviderConfigurationResult {
	valid: true;
}

export type ShutdownBlockReason = 'timeout' | 'write_failure';

export type PrepareShutdownResult =
	{ state: 'ready' } | { state: 'blocked'; reason: ShutdownBlockReason; message: string };

export type DesktopInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface LiveToken {
	id: string;
	generation: number;
}

export type LiveRecord =
	{ kind: 'status'; status: ConnectionStatus } | { kind: 'ohlc'; update: LiveOhlcUpdate };

export interface LiveFrame {
	subscription: LiveToken;
	sequence: number;
	records: LiveRecord[];
}

export type LiveResyncReason = 'overflow' | 'ack_timeout' | 'delivery_failure';

export type LiveHealth =
	| { state: 'active' }
	| { state: 'resync_required'; reason: LiveResyncReason }
	| { state: 'expired' };

export interface SubscribeLiveResponse {
	subscription: LiveToken;
}

export interface LiveChannelLike<T = LiveFrame> {
	onmessage: ((message: T) => void) | null;
}

export type LiveChannelFactory = () => LiveChannelLike<LiveFrame>;
