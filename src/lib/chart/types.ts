import type { Candle } from '#lib/types/market.ts';

export interface ChartLayout {
	width: number;
	height: number;
	plotWidth: number;
	plotHeight: number;
	priceScaleWidth: number;
	timeScaleHeight: number;
}

export interface Viewport {
	/** Fractional Candle slot index aligned with the right edge of the plot area */
	rightIndex: number;
	/** Horizontal pixels per Candle slot */
	candleStep: number;
}

export interface VisibleRange {
	startIndex: number;
	endIndex: number;
}

export type PriceScaleMode = 'linear' | 'log';

export interface PriceScaleState {
	mode: PriceScaleMode;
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

export interface ChartRenderState {
	candles: readonly Candle[];
	layout: ChartLayout;
	viewport: Viewport;
	visibleRange: VisibleRange;
	priceScale: PriceScaleState;
	priceTicks: PriceTick[];
	timeTicks: TimeTick[];
}

export interface ChartTheme {
	background: string;
	gridLine: string;
	axisBorder: string;
	axisText: string;
	bullish: string;
	bearish: string;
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
	fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
	fontSize: 11
};
