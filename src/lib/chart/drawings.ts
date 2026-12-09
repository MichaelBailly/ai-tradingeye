import type { RectanglePoints, RectangleStyle } from '#lib/types/drawings.ts';
import { TIMEFRAME_SECONDS, type Candle, type Timeframe } from '#lib/types/market.ts';
import { getCandleCloseTimeSeconds } from './lastPrice';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import type { ChartLayout, ChartRenderState, PriceScaleState, Viewport } from './types';

export const MIN_RECTANGLE_WIDTH_PX = 6;
export const MIN_DRAWING_PRICE = 1e-12;

export interface RectangleGeometry {
	left: number;
	top: number;
	width: number;
	height: number;
	right: number;
	bottom: number;
}

export function addTimeframeSteps(
	openTimeSeconds: number,
	steps: number,
	timeframe: Timeframe
): number {
	if (steps === 0) return openTimeSeconds;
	if (timeframe === '1M') {
		const date = new Date(openTimeSeconds * 1000);
		return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + steps, 1) / 1000);
	}
	return openTimeSeconds + steps * TIMEFRAME_SECONDS[timeframe];
}

function monthDiff(fromSeconds: number, toSeconds: number): number {
	const from = new Date(fromSeconds * 1000);
	const to = new Date(toSeconds * 1000);
	return (
		(to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
	);
}

/**
 * Converts a Candle slot index (including negative past slots and positive future slots
 * past the Forming Candle) to a UTC Unix timestamp in seconds.
 */
export function indexToTimestamp(
	slotIndex: number,
	candles: readonly Candle[],
	timeframe: Timeframe
): number | null {
	if (candles.length === 0 || !Number.isFinite(slotIndex)) return null;
	const slot = Math.round(slotIndex);
	const lastIdx = candles.length - 1;

	if (slot >= 0 && slot <= lastIdx) {
		return candles[slot].openTime;
	}
	if (slot > lastIdx) {
		return addTimeframeSteps(candles[lastIdx].openTime, slot - lastIdx, timeframe);
	}
	return addTimeframeSteps(candles[0].openTime, slot, timeframe);
}

/**
 * Maps a UTC Unix timestamp in seconds to a Candle slot index on the active Time Scale:
 * - Within loaded history: enclosing Candle slot via binary search
 * - Beyond the Forming Candle: projected linearly forward using active Timeframe duration
 * - Before the oldest loaded Candle: projected linearly backward
 */
export function timestampToIndex(
	timestamp: number,
	candles: readonly Candle[],
	timeframe: Timeframe
): number | null {
	if (candles.length === 0 || !Number.isFinite(timestamp)) return null;

	const firstOpen = candles[0].openTime;
	const lastIdx = candles.length - 1;
	const lastOpen = candles[lastIdx].openTime;

	if (timestamp < firstOpen) {
		if (timeframe === '1M') {
			return monthDiff(firstOpen, timestamp);
		}
		return (timestamp - firstOpen) / TIMEFRAME_SECONDS[timeframe];
	}

	if (timestamp >= lastOpen) {
		const formingClose = getCandleCloseTimeSeconds(timeframe, lastOpen);
		if (timestamp < formingClose) {
			return lastIdx;
		}
		if (timeframe === '1M') {
			return lastIdx + monthDiff(lastOpen, timestamp);
		}
		return lastIdx + (timestamp - lastOpen) / TIMEFRAME_SECONDS[timeframe];
	}

	// Binary search for enclosing candle: candles[i].openTime <= timestamp < candles[i + 1].openTime
	let lo = 0;
	let hi = lastIdx;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const midOpen = candles[mid].openTime;
		if (midOpen === timestamp) return mid;
		if (midOpen < timestamp) {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return Math.max(0, hi);
}

export function resolveRectangleGeometry(
	points: RectanglePoints,
	candles: readonly Candle[],
	timeframe: Timeframe,
	viewport: Viewport,
	priceScale: PriceScaleState,
	layout: ChartLayout
): RectangleGeometry | null {
	if (layout.plotWidth <= 0 || layout.plotHeight <= 0 || candles.length === 0) return null;

	const index1 = timestampToIndex(points[0].time, candles, timeframe);
	const index2 = timestampToIndex(points[1].time, candles, timeframe);
	if (index1 === null || index2 === null) return null;

	const x1 = indexToX(index1, viewport, layout.plotWidth);
	const x2 = indexToX(index2, viewport, layout.plotWidth);
	const y1 = priceToY(
		points[0].price,
		priceScale.min,
		priceScale.max,
		layout.plotHeight,
		priceScale.mode
	);
	const y2 = priceToY(
		points[1].price,
		priceScale.min,
		priceScale.max,
		layout.plotHeight,
		priceScale.mode
	);

	if (
		!Number.isFinite(x1) ||
		!Number.isFinite(x2) ||
		!Number.isFinite(y1) ||
		!Number.isFinite(y2)
	) {
		return null;
	}

	const rawWidth = Math.abs(x2 - x1);
	let left: number;
	let width: number;
	if (rawWidth < MIN_RECTANGLE_WIDTH_PX) {
		const centerX = (x1 + x2) / 2;
		left = centerX - MIN_RECTANGLE_WIDTH_PX / 2;
		width = MIN_RECTANGLE_WIDTH_PX;
	} else {
		left = Math.min(x1, x2);
		width = rawWidth;
	}

	const top = Math.min(y1, y2);
	const height = Math.max(1, Math.abs(y2 - y1));

	return {
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height
	};
}

export function hexToRgba(hex: string, opacity: number): string {
	const clean = hex.startsWith('#') ? hex.slice(1) : hex;
	const clampedOpacity = Math.max(0, Math.min(1, opacity));
	if (clean.length !== 6) {
		return `rgba(41, 98, 255, ${clampedOpacity})`;
	}
	const r = Number.parseInt(clean.slice(0, 2), 16);
	const g = Number.parseInt(clean.slice(2, 4), 16);
	const b = Number.parseInt(clean.slice(4, 6), 16);
	if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
		return `rgba(41, 98, 255, ${clampedOpacity})`;
	}
	return `rgba(${r}, ${g}, ${b}, ${clampedOpacity})`;
}

function drawSingleRectangle(
	ctx: CanvasRenderingContext2D,
	points: RectanglePoints,
	style: RectangleStyle,
	state: ChartRenderState
): void {
	const geom = resolveRectangleGeometry(
		points,
		state.candles,
		state.timeframe,
		state.viewport,
		state.priceScale,
		state.layout
	);
	if (!geom) return;

	// Viewport culling
	if (
		geom.right < -style.borderWidth ||
		geom.left > state.layout.plotWidth + style.borderWidth ||
		geom.bottom < -style.borderWidth ||
		geom.top > state.layout.plotHeight + style.borderWidth
	) {
		return;
	}

	if (style.fillOpacity > 0) {
		ctx.fillStyle = hexToRgba(style.fillColor, style.fillOpacity);
		ctx.fillRect(geom.left, geom.top, geom.width, geom.height);
	}

	if (style.borderOpacity > 0 && style.borderWidth > 0) {
		ctx.strokeStyle = hexToRgba(style.borderColor, style.borderOpacity);
		ctx.lineWidth = style.borderWidth;
		ctx.strokeRect(geom.left, geom.top, geom.width, geom.height);
	}
}

export function drawRectangles(ctx: CanvasRenderingContext2D, state: ChartRenderState): void {
	const { drawings, draftDrawing } = state;
	if (drawings.length === 0 && !draftDrawing) return;

	ctx.save();
	for (const drawing of drawings) {
		if (drawing.type === 'rectangle') {
			drawSingleRectangle(ctx, drawing.points, drawing.style, state);
		}
	}
	if (draftDrawing && draftDrawing.type === 'rectangle') {
		drawSingleRectangle(ctx, draftDrawing.points, draftDrawing.style, state);
	}
	ctx.restore();
}
