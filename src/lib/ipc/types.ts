import type {
	Drawing,
	CreateDrawingInput,
	UpdateDrawingInput,
	DrawingsResponse,
	DrawingType
} from '#lib/types/drawings.ts';
import type {
	DrawingTemplate,
	DrawingTemplatesResponse,
	CreateDrawingTemplateInput,
	DrawingStyleByType
} from '#lib/types/drawingTemplates.ts';
import type {
	OkxRegion,
	CandlesResponse,
	DataProvider,
	InstrumentsResponse
} from '#lib/types/market.ts';
import type { MagnetMode } from '#lib/chart/magnet.ts';
import type { ChartAppearance } from '#lib/chart/appearance.ts';
import type {
	BollingerPreferences,
	PriceScalePreferences,
	RsiPreferences
} from '#lib/chart/preferences.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type {
	FibonacciRetracementStyle,
	HorizontalLineStyle,
	RayStyle,
	RectangleStyle
} from '#lib/types/drawings.ts';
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

export interface IndicatorPreferences {
	rsi: Required<RsiPreferences>;
	bollinger: BollingerPreferences;
}

export interface DrawingDefaults {
	rectangle: RectangleStyle;
	fibonacciRetracement: FibonacciRetracementStyle;
	ray: RayStyle;
	horizontalLine: HorizontalLineStyle;
}

export interface AppSkinPreferences {
	nightDrive: boolean;
	/** null follows the system until the first explicit choice. */
	animateEffects: boolean | null;
}

export interface DesktopPreferences {
	appSkin: AppSkinPreferences;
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
	okxRegion: OkxRegion;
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

export type DesktopInvoke = <K extends keyof DesktopCommands>(
	command: K,
	args: DesktopCommands[K]['args']
) => Promise<DesktopCommands[K]['result']>;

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

export interface DesktopCommands {
	load_preferences: { args: Record<string, never>; result: LoadPreferencesResult };
	save_preferences: { args: { preferences: DesktopPreferences }; result: null };
	prepare_shutdown: { args: Record<string, never>; result: PrepareShutdownResult };
	set_okx_region: { args: { region: OkxRegion }; result: ProviderConfiguration };
	get_provider_configuration: { args: Record<string, never>; result: ProviderConfiguration };
	test_provider_configuration: {
		args: { input: ProviderConfigurationInput };
		result: TestProviderConfigurationResult;
	};
	apply_provider_configuration: {
		args: { input: ProviderConfigurationInput };
		result: ProviderConfiguration;
	};
	clear_provider_credentials: { args: Record<string, never>; result: ProviderConfiguration };
	list_drawings: { args: { instrument: string }; result: DrawingsResponse };
	create_drawing: { args: { input: CreateDrawingInput }; result: Drawing };
	update_drawing: { args: { id: string; input: UpdateDrawingInput }; result: Drawing };
	delete_drawing: { args: { id: string }; result: null };
	list_drawing_templates: { args: { type: DrawingType }; result: DrawingTemplatesResponse };
	create_drawing_template: { args: { input: CreateDrawingTemplateInput }; result: DrawingTemplate };
	rename_drawing_template: { args: { id: string; name: string }; result: DrawingTemplate };
	overwrite_drawing_template: {
		args: { id: string; revision: number; style: DrawingStyleByType[DrawingType] };
		result: DrawingTemplate;
	};
	delete_drawing_template: { args: { id: string; revision: number }; result: null };
	list_instruments: {
		args: { query?: string; provider?: DataProvider };
		result: InstrumentsResponse;
	};
	load_candles: {
		args: { instrument: string; timeframe: Timeframe; jobId?: string; cachedOnly?: boolean };
		result: CandlesResponse;
	};
	backfill_history: {
		args: { instrument: string; timeframe: Timeframe; jobId: string };
		result: CandlesResponse;
	};
	cancel_history: { args: { jobId: string }; result: null };
	subscribe_live: {
		args: { instrument: string; timeframe: Timeframe; subscription: LiveToken };
		result: SubscribeLiveResponse;
	};
	unsubscribe_live: { args: { subscription: LiveToken }; result: null };
	ack_live: { args: { subscription: LiveToken; sequence: number }; result: LiveHealth };
}
// User edits must drain on close. Background archive/cache work is cancelled on disposal.
export const WRITE_COMMANDS: ReadonlySet<keyof DesktopCommands> = new Set([
	'save_preferences',
	'set_okx_region',
	'apply_provider_configuration',
	'clear_provider_credentials',
	'create_drawing',
	'update_drawing',
	'delete_drawing',
	'create_drawing_template',
	'rename_drawing_template',
	'overwrite_drawing_template',
	'delete_drawing_template'
]);
export type DesktopHandlers = {
	[K in keyof DesktopCommands]: (
		args: DesktopCommands[K]['args']
	) => DesktopCommands[K]['result'] | Promise<DesktopCommands[K]['result']>;
};
export interface DesktopBridge {
	onWindowVisibility(handler: (visible: boolean) => void): () => void;
	invoke: DesktopInvoke;
	onFrame(handler: (frame: LiveFrame) => void): () => void;
	onClose(handler: () => void): () => void;
	destroy(): void;
}
declare global {
	interface Window {
		desktop: DesktopBridge;
	}
}
