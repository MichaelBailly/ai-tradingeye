import type { Drawing, RectanglePoints, RectangleStyle } from '#lib/types/drawings.ts';
import { TIMEFRAME_SECONDS, type Candle, type Timeframe } from '#lib/types/market.ts';
import { getCandleCloseTimeSeconds } from './lastPrice';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import type { ChartLayout, ChartRenderState, PriceScaleState, Viewport } from './types';

export const MIN_RECTANGLE_WIDTH_PX = 6;
export const MIN_DRAWING_PRICE = 1e-12;
export const HANDLE_RADIUS_PX = 4;
export const HANDLE_HIT_RADIUS_PX = 8;
export const BORDER_HIT_TOLERANCE_PX = 6;

export type RectangleHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface RectangleHandle {
	id: RectangleHandleId;
	x: number;
	y: number;
}

export type DrawingHitResult =
	| { kind: 'handle'; drawingId: string; handle: RectangleHandleId }
	| { kind: 'border'; drawingId: string }
	| { kind: 'interior'; drawingId: string };

export interface RectangleGeometry {
	left: number;
	top: number;
	width: number;
	height: number;
	right: number;
	bottom: number;
}

export interface DrawingProjectionContext {
	candles: readonly Candle[];
	timeframe: Timeframe;
	viewport: Viewport;
	priceScale: PriceScaleState;
	layout: ChartLayout;
}

export interface HitTestDrawingsOptions {
	includeUnselectedInterior?: boolean;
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
	context: DrawingProjectionContext
): RectangleGeometry | null {
	const { candles, timeframe, viewport, priceScale, layout } = context;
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
	const geom = resolveRectangleGeometry(points, state);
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

export function getRectangleHandles(geom: RectangleGeometry): RectangleHandle[] {
	const midX = (geom.left + geom.right) / 2;
	const midY = (geom.top + geom.bottom) / 2;
	// Corners first so small rectangles prioritize corner handles over edge midpoints
	return [
		{ id: 'nw', x: geom.left, y: geom.top },
		{ id: 'ne', x: geom.right, y: geom.top },
		{ id: 'se', x: geom.right, y: geom.bottom },
		{ id: 'sw', x: geom.left, y: geom.bottom },
		{ id: 'n', x: midX, y: geom.top },
		{ id: 'e', x: geom.right, y: midY },
		{ id: 's', x: midX, y: geom.bottom },
		{ id: 'w', x: geom.left, y: midY }
	];
}

export function getHandleCursor(handle: RectangleHandleId): string {
	switch (handle) {
		case 'nw':
		case 'se':
			return 'nwse-resize';
		case 'ne':
		case 'sw':
			return 'nesw-resize';
		case 'n':
		case 's':
			return 'ns-resize';
		case 'e':
		case 'w':
			return 'ew-resize';
	}
}

function isPointNearBorder(
	x: number,
	y: number,
	geom: RectangleGeometry,
	tolerance: number
): boolean {
	const withinExpandedBounds =
		x >= geom.left - tolerance &&
		x <= geom.right + tolerance &&
		y >= geom.top - tolerance &&
		y <= geom.bottom + tolerance;
	if (!withinExpandedBounds) return false;

	return (
		Math.abs(x - geom.left) <= tolerance ||
		Math.abs(x - geom.right) <= tolerance ||
		Math.abs(y - geom.top) <= tolerance ||
		Math.abs(y - geom.bottom) <= tolerance
	);
}

function isPointInInterior(x: number, y: number, geom: RectangleGeometry): boolean {
	return x >= geom.left && x <= geom.right && y >= geom.top && y <= geom.bottom;
}

/**
 * Hit-tests Drawings in reverse z-order (topmost first):
 * 1. Active resize handles on the selected Drawing
 * 2. Rectangle borders (with comfortable pixel tolerance)
 * 3. Selected Rectangle's interior — or any Rectangle's interior in reverse z-order
 *    when `options.includeUnselectedInterior` is enabled (e.g. double-click to open Settings).
 */
export function hitTestDrawings(
	x: number,
	y: number,
	drawings: readonly Drawing[],
	selectedDrawingId: string | null,
	context: DrawingProjectionContext,
	options?: HitTestDrawingsOptions
): DrawingHitResult | null {
	if (drawings.length === 0) return null;

	let selectedGeom: RectangleGeometry | null = null;

	// 1. Active resize handles on the selected Rectangle
	if (selectedDrawingId !== null) {
		const selected = drawings.find((d) => d.id === selectedDrawingId);
		if (selected && selected.type === 'rectangle') {
			selectedGeom = resolveRectangleGeometry(selected.points, context);
			if (selectedGeom) {
				const handles = getRectangleHandles(selectedGeom);
				for (const handle of handles) {
					if (Math.hypot(x - handle.x, y - handle.y) <= HANDLE_HIT_RADIUS_PX) {
						return { kind: 'handle', drawingId: selected.id, handle: handle.id };
					}
				}
			}
		}
	}

	// 2. Rectangle borders in reverse z-order (topmost first)
	for (let i = drawings.length - 1; i >= 0; i--) {
		const drawing = drawings[i];
		if (drawing.type !== 'rectangle') continue;
		const geom = resolveRectangleGeometry(drawing.points, context);
		if (!geom) continue;
		const tolerance = Math.max(BORDER_HIT_TOLERANCE_PX, drawing.style.borderWidth / 2 + 4);
		if (isPointNearBorder(x, y, geom, tolerance)) {
			return { kind: 'border', drawingId: drawing.id };
		}
	}

	// 3. Rectangle interiors
	if (options?.includeUnselectedInterior) {
		for (let i = drawings.length - 1; i >= 0; i--) {
			const drawing = drawings[i];
			if (drawing.type !== 'rectangle') continue;
			const geom = resolveRectangleGeometry(drawing.points, context);
			if (geom && isPointInInterior(x, y, geom)) {
				return { kind: 'interior', drawingId: drawing.id };
			}
		}
	} else if (selectedDrawingId !== null && selectedGeom && isPointInInterior(x, y, selectedGeom)) {
		return { kind: 'interior', drawingId: selectedDrawingId };
	}

	return null;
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

/**
 * Draws the selection outline and 8 resize handles for the selected Drawing
 * on top of Candles (and before crosshair lines).
 */
export function drawSelectedDrawingOverlay(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState
): void {
	const { selectedDrawingId, drawings } = state;
	if (selectedDrawingId === null) return;

	const selected = drawings.find((d) => d.id === selectedDrawingId);
	if (!selected || selected.type !== 'rectangle') return;

	const geom = resolveRectangleGeometry(selected.points, state);
	if (!geom) return;

	const margin = HANDLE_RADIUS_PX + 2;
	if (
		geom.right < -margin ||
		geom.left > state.layout.plotWidth + margin ||
		geom.bottom < -margin ||
		geom.top > state.layout.plotHeight + margin
	) {
		return;
	}

	ctx.save();

	// Crisp selection highlight outline on top of Candles
	ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
	ctx.lineWidth = 1;
	ctx.setLineDash([4, 3]);
	ctx.strokeRect(geom.left, geom.top, geom.width, geom.height);
	ctx.setLineDash([]);

	// 8 resize handles (4 corners + 4 edge midpoints)
	const handles = getRectangleHandles(geom);
	ctx.fillStyle = '#ffffff';
	ctx.strokeStyle = '#2962ff';
	ctx.lineWidth = 1.5;

	for (const handle of handles) {
		ctx.beginPath();
		ctx.arc(handle.x, handle.y, HANDLE_RADIUS_PX, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();
	}

	ctx.restore();
}
