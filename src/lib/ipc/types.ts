import type { ChartAppearance } from '#lib/chart/appearance.ts';
import type {
	BollingerPreferences,
	PriceScalePreferences,
	RsiPreferences
} from '#lib/chart/preferences.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type { FibonacciRetracementStyle, RayStyle, RectangleStyle } from '#lib/types/drawings.ts';
import type { Timeframe } from '#lib/types/market.ts';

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

export type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
