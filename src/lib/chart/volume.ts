import { isGapCandle, type Candle } from '#lib/types/market.ts';
import { indexToX } from './timeScale';
import type { ChartLayout, ChartTheme, Viewport, ViewportIndexSlice } from './types';

export const VOLUME_HEIGHT_RATIO = 0.18;

export interface VolumeBar {
	index: number;
	x: number;
	y: number;
	width: number;
	height: number;
	isBullish: boolean;
}

export function computeVolumeBars(
	candles: readonly Candle[],
	viewportRange: ViewportIndexSlice,
	viewport: Viewport,
	layout: ChartLayout,
	heightRatio = VOLUME_HEIGHT_RATIO
): VolumeBar[] {
	if (
		candles.length === 0 ||
		viewportRange.endIndex < viewportRange.startIndex ||
		layout.plotWidth <= 0 ||
		layout.plotHeight <= 0
	) {
		return [];
	}

	let maxVolume = 0;
	for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
		const candle = candles[i];
		if (candle && candle.volume > maxVolume) {
			maxVolume = candle.volume;
		}
	}

	if (maxVolume <= 0) {
		return [];
	}

	const maxBarHeight = layout.plotHeight * heightRatio;
	const barWidth = Math.max(1, Math.floor(viewport.candleStep * 0.7));
	const halfWidth = barWidth / 2;
	const bars: VolumeBar[] = [];

	for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
		const candle = candles[i];
		if (!candle || isGapCandle(candle) || candle.volume <= 0) continue;

		const centerX = indexToX(i, viewport, layout.plotWidth);
		const height = Math.max(1, Math.round((candle.volume / maxVolume) * maxBarHeight));
		const y = layout.plotHeight - height;

		bars.push({
			index: i,
			x: Math.round(centerX - halfWidth),
			y,
			width: barWidth,
			height,
			isBullish: candle.close >= candle.open
		});
	}

	return bars;
}

export function drawVolumeOverlay(
	ctx: CanvasRenderingContext2D,
	candles: readonly Candle[],
	viewportRange: ViewportIndexSlice,
	viewport: Viewport,
	layout: ChartLayout,
	theme: ChartTheme,
	neon = false
): void {
	const bars = computeVolumeBars(candles, viewportRange, viewport, layout);
	if (bars.length === 0) return;

	if (neon) {
		for (const bullish of [true, false]) {
			const tint = bullish ? theme.bullish : theme.bearish;
			const fade = ctx.createLinearGradient(
				0,
				layout.plotHeight * (1 - VOLUME_HEIGHT_RATIO),
				0,
				layout.plotHeight
			);
			fade.addColorStop(0, tint + '48');
			fade.addColorStop(1, tint + '13');
			ctx.fillStyle = fade;
			ctx.beginPath();
			for (const bar of bars)
				if (bar.isBullish === bullish) ctx.rect(bar.x, bar.y, bar.width, bar.height);
			ctx.fill();
			ctx.fillStyle = tint + '59';
			for (const bar of bars)
				if (bar.isBullish === bullish) ctx.fillRect(bar.x, bar.y, bar.width, 1);
		}
		return;
	}
	for (const bar of bars) {
		ctx.fillStyle = bar.isBullish ? theme.bullishVolume : theme.bearishVolume;
		ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
	}
}
