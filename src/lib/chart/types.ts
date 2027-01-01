import type { MagnetTarget } from '#lib/chart/magnet.ts';
import type { RsiDivergence, RsiFailureSwing } from './rsiPatterns';
import type { RsiThresholds } from './rsi';
import type { RsiAppearance } from '#lib/indicators/appearance.ts';
import type { BollingerSettings, BollingerValue } from './bollinger';
import type { Drawing, DrawingDraft, DrawingTool } from '#lib/types/drawings.ts';
import type { AssetClass, Candle, Timeframe } from '#lib/types/market.ts';
import type { TimezoneMode } from './timezone';

export interface ChartLayout {
	width: number;
	height: number;
	plotWidth: number;
	plotHeight: number;
	/** Height below the price pane; the Time Scale sits below both panes. */
	rsiHeight?: number;
	priceScaleWidth: number;
	timeScaleHeight: number;
}

export interface Viewport {
	/** Fractional Candle slot index aligned with the right edge of the plot area */
	rightIndex: number;
	/** Horizontal pixels per Candle slot */
	candleStep: number;
}

export interface ViewportIndexSlice {
	startIndex: number;
	endIndex: number;
}

export type PriceScaleMode = 'linear' | 'log';

export interface PriceScaleState {
	mode: PriceScaleMode;
	preferredMode?: PriceScaleMode;
	autoFit: boolean;
	min: number;
	max: number;
}

export interface TimeTick {
	index: number;
	x: number;
	openTime: number;
	label: string;
}

export interface PriceTick {
	price: number;
	y: number;
	label: string;
}

export interface CrosshairState {
	slotIndex: number;
	candleIndex: number | null;
	candle: Candle | null;
	x: number;
	y: number;
	price: number;
	priceLabel: string;
	timeLabel: string;
}

export interface LastPriceState {
	price: number;
	y: number;
	isBullish: boolean;
	priceLabel: string;
	countdownLabel: string | null;
	isVisible: boolean;
}

export interface RsiState {
	failureSwings: readonly RsiFailureSwing[];
	failureSwingsEnabled: boolean;
	divergences: readonly RsiDivergence[];
	divergenceEnabled: boolean;
	thresholds: RsiThresholds;
	appearance: RsiAppearance;
	length: number;
	values: readonly (number | null)[];
}

export interface ChartRenderState {
	magnetTarget?: MagnetTarget | null;
	bollinger?: (BollingerSettings & { values: readonly (BollingerValue | null)[] }) | null;
	rsi?: RsiState | null;
	priceDecimals?: number;
	hideVolume?: boolean;
	assetClass?: AssetClass;
	candles: readonly Candle[];
	timeframe: Timeframe;
	lockAllDrawings?: boolean;
	drawings: readonly Drawing[];
	draftDrawing: DrawingDraft | null;
	selectedDrawingId: string | null;
	activeTool: DrawingTool;
	layout: ChartLayout;
	viewport: Viewport;
	viewportRange: ViewportIndexSlice;
	priceScale: PriceScaleState;
	priceTicks: PriceTick[];
	timeTicks: TimeTick[];
	crosshair: CrosshairState | null;
	lastPrice: LastPriceState | null;
	timezone: TimezoneMode;
}

export interface ChartBackgroundGradient {
	readonly top: string;
	readonly bottom: string;
}

export interface CandlePartAppearance {
	readonly enabled: boolean;
	readonly bullish: string;
	readonly bearish: string;
}

export interface CandlesAppearance {
	readonly body: CandlePartAppearance;
	readonly border: CandlePartAppearance;
	readonly wick: CandlePartAppearance;
}

export interface ChartTheme {
	background: string;
	backgroundGradient?: ChartBackgroundGradient | null;
	gridLine: string;
	verticalGridLine?: string | null;
	horizontalGridLine?: string | null;
	axisBorder: string;
	axisText: string;
	bullish: string;
	bearish: string;
	bullishVolume: string;
	bearishVolume: string;
	candles?: CandlesAppearance;
	lastPriceBullishText?: string;
	lastPriceBullishCountdownText?: string;
	lastPriceBearishText?: string;
	lastPriceBearishCountdownText?: string;
	crosshairLine: string;
	crosshairPillBg: string;
	crosshairPillText: string;
	fontFamily: string;
	fontSize: number;
}

export const DEFAULT_CHART_THEME: ChartTheme = {
	background: '#131722',
	gridLine: 'rgba(42, 46, 57, 0.55)',
	axisBorder: '#2a2e39',
	axisText: '#787b86',
	bullish: '#26a69a',
	bearish: '#ef5350',
	bullishVolume: 'rgba(38, 166, 154, 0.32)',
	bearishVolume: 'rgba(239, 83, 80, 0.32)',
	crosshairLine: 'rgba(149, 152, 161, 0.7)',
	crosshairPillBg: '#363a45',
	crosshairPillText: '#f0f3fa',
	fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
	fontSize: 11
};
