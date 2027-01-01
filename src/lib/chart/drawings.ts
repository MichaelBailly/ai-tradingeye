import {
	validateRectangleStyle,
	validateRayStyle,
	validateHorizontalLineStyle,
	validateFibonacciRetracementStyle,
	type FibonacciRetracementStyle,
	type HorizontalLinePoints
} from '#lib/types/drawings.ts';
import type {
	Drawing,
	DrawingDraft,
	DrawingPoint,
	DrawingPoints,
	DrawingType,
	RectangleDrawing,
	RectanglePoints,
	RectangleStyle
} from '#lib/types/drawings.ts';
import type { Candle, Timeframe } from '#lib/types/market.ts';
import { getLastPriceBadgeInk } from './appearance';
import { priceToY, formatPrice } from './priceScale';
import { addTimeframeSteps, indexToTimestamp, indexToX, timestampToIndex } from './timeScale';
export { addTimeframeSteps, indexToTimestamp, timestampToIndex };
import type { ChartLayout, ChartRenderState, ChartTheme, PriceScaleState, Viewport } from './types';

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
	| { kind: 'handle'; drawingId: string; handle: DrawingHandleId }
	| { kind: 'border'; drawingId: string }
	| { kind: 'interior'; drawingId: string };

/** Bounds shared by selection UI; each Drawing type owns its projection. */
export interface DrawingGeometry {
	left: number;
	top: number;
	width: number;
	height: number;
	right: number;
	bottom: number;
}

export interface DrawingProjectionContext {
	lockAllDrawings?: boolean;
	candles: readonly Candle[];
	timeframe: Timeframe;
	viewport: Viewport;
	priceScale: PriceScaleState;
	layout: ChartLayout;
}

export type RectangleGeometry = DrawingGeometry;
export type DrawingHandleId = RectangleHandleId | 'p1' | 'p2';
export interface DrawingHandle {
	id: DrawingHandleId;
	x: number;
	y: number;
}

export function resolveDrawingGeometry(
	drawing: Drawing,
	context: DrawingProjectionContext
): DrawingGeometry | null {
	switch (drawing.type) {
		case 'horizontal_line':
			return resolveHorizontalLineGeometry(drawing.points, context);
		case 'ray':
			return resolveRayGeometry(drawing.points, context);
		case 'fibonacci_retracement':
			return resolveFibonacciGeometry(drawing.points, drawing.style, context);
		case 'rectangle':
			return resolveRectangleGeometry(drawing.points, context);
	}
}

export interface HorizontalLineGeometry extends DrawingGeometry {
	y: number;
}

export function resolveHorizontalLineGeometry(
	points: HorizontalLinePoints,
	context: DrawingProjectionContext
): HorizontalLineGeometry | null {
	const { priceScale, layout } = context;
	if (layout.plotWidth <= 0 || layout.plotHeight <= 0) return null;
	const y = priceToY(
		points[0].price,
		priceScale.min,
		priceScale.max,
		layout.plotHeight,
		priceScale.mode
	);
	if (!Number.isFinite(y) || y < 0 || y > layout.plotHeight) return null;
	return {
		y,
		left: 0,
		right: layout.plotWidth,
		top: y,
		bottom: y,
		width: layout.plotWidth,
		height: 0
	};
}

interface ScreenPoint {
	x: number;
	y: number;
}

export interface RayGeometry extends DrawingGeometry {
	anchors: [ScreenPoint, ScreenPoint];
	/** The visible portion of the half-line, clipped to the price plot. */
	segment: [ScreenPoint, ScreenPoint];
	collapsed: boolean;
}

export function resolveRayGeometry(
	points: DrawingPoints,
	context: DrawingProjectionContext
): RayGeometry | null {
	const { candles, timeframe, viewport, priceScale, layout } = context;
	if (!candles.length || layout.plotWidth <= 0 || layout.plotHeight <= 0) return null;
	const anchors = points.map((point) => {
		const index = timestampToIndex(point.time, candles, timeframe);
		return {
			x: index === null ? NaN : indexToX(index, viewport, layout.plotWidth),
			y: priceToY(point.price, priceScale.min, priceScale.max, layout.plotHeight, priceScale.mode)
		};
	}) as [ScreenPoint, ScreenPoint];
	if (anchors.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
	const [origin, direction] = anchors;
	const length = Math.hypot(direction.x - origin.x, direction.y - origin.y);
	let segment: [ScreenPoint, ScreenPoint];
	const collapsed = length === 0;
	if (collapsed) {
		if (origin.x < 0 || origin.x > layout.plotWidth || origin.y < 0 || origin.y > layout.plotHeight)
			return null;
		segment = [origin, origin];
	} else {
		// Intersect the forward half-line with both plot slabs. Finite endpoints
		// avoid arbitrary large extensions and retain Rays entering from offscreen.
		const dx = (direction.x - origin.x) / length;
		const dy = (direction.y - origin.y) / length;
		let enter = 0;
		let exit = Infinity;
		for (const [position, delta, limit] of [
			[origin.x, dx, layout.plotWidth],
			[origin.y, dy, layout.plotHeight]
		]) {
			if (delta === 0) {
				if (position < 0 || position > limit) return null;
			} else {
				const a = -position / delta;
				const b = (limit - position) / delta;
				enter = Math.max(enter, Math.min(a, b));
				exit = Math.min(exit, Math.max(a, b));
			}
		}
		if (exit < enter || !Number.isFinite(exit)) return null;
		segment = [
			{ x: origin.x + enter * dx, y: origin.y + enter * dy },
			{ x: origin.x + exit * dx, y: origin.y + exit * dy }
		];
	}
	const left = Math.min(segment[0].x, segment[1].x);
	const right = Math.max(segment[0].x, segment[1].x);
	const top = Math.min(segment[0].y, segment[1].y);
	const bottom = Math.max(segment[0].y, segment[1].y);
	return {
		anchors,
		segment,
		collapsed,
		left,
		right,
		top,
		bottom,
		width: right - left,
		height: bottom - top
	};
}

export interface FibonacciGeometry extends DrawingGeometry {
	anchors: [{ x: number; y: number }, { x: number; y: number }];
	levels: { ratio: number; price: number; y: number; color: string }[];
}

export function resolveFibonacciGeometry(
	points: DrawingPoints,
	style: FibonacciRetracementStyle,
	context: DrawingProjectionContext
): FibonacciGeometry | null {
	const { candles, timeframe, viewport, priceScale, layout } = context;
	if (!candles.length || layout.plotWidth <= 0 || layout.plotHeight <= 0) return null;
	const anchors = points.map((point) => {
		const index = timestampToIndex(point.time, candles, timeframe);
		return {
			x: index === null ? NaN : indexToX(index, viewport, layout.plotWidth),
			y: priceToY(point.price, priceScale.min, priceScale.max, layout.plotHeight, priceScale.mode)
		};
	});
	if (anchors.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
	const [zero, one] = style.reverse ? [points[1], points[0]] : points;
	const logAnchorsValid = priceScale.mode !== 'log' || (zero.price > 0 && one.price > 0);
	const levels = !logAnchorsValid
		? []
		: style.levels
				.filter((level) => level.enabled)
				.flatMap((level) => {
					const price =
						priceScale.mode === 'log'
							? Math.exp(
									Math.log(zero.price) + (Math.log(one.price) - Math.log(zero.price)) * level.ratio
								)
							: zero.price + (one.price - zero.price) * level.ratio;
					if (!Number.isFinite(price) || (priceScale.mode === 'log' && price <= 0)) return [];
					const normalizedPrice = price === 0 ? 0 : price;
					const y = priceToY(
						normalizedPrice,
						priceScale.min,
						priceScale.max,
						layout.plotHeight,
						priceScale.mode
					);
					return Number.isFinite(y)
						? [
								{
									ratio: level.ratio,
									price: normalizedPrice,
									y,
									color: style.useSingleColor ? style.singleColor : level.color
								}
							]
						: [];
				});
	let left = Math.min(anchors[0].x, anchors[1].x);
	let right = Math.max(anchors[0].x, anchors[1].x);
	if (!style.extendLeft && !style.extendRight && right - left < 24) {
		const center = (left + right) / 2;
		left = center - 12;
		right = center + 12;
	}
	if (style.extendLeft) left = 0;
	if (style.extendRight) right = layout.plotWidth;
	const ys = [...anchors.map((point) => point.y), ...levels.map((level) => level.y)];
	const top = Math.min(...ys);
	const bottom = Math.max(...ys);
	return {
		left,
		right,
		width: right - left,
		top,
		bottom,
		height: bottom - top,
		anchors: [anchors[0], anchors[1]],
		levels
	};
}

export function getDrawingHandles(
	drawing: Drawing,
	context: DrawingProjectionContext
): DrawingHandle[] {
	if (drawing.locked || context.lockAllDrawings) return [];
	switch (drawing.type) {
		case 'horizontal_line': {
			const geometry = resolveHorizontalLineGeometry(drawing.points, context);
			return geometry ? [{ id: 'p1', x: context.layout.plotWidth / 2, y: geometry.y }] : [];
		}
		case 'ray': {
			const geometry = resolveRayGeometry(drawing.points, context);
			return geometry
				? geometry.collapsed
					? [{ id: 'p1', ...geometry.anchors[0] }]
					: [
							{ id: 'p1', ...geometry.anchors[0] },
							{ id: 'p2', ...geometry.anchors[1] }
						]
				: [];
		}
		case 'fibonacci_retracement': {
			const geometry = resolveFibonacciGeometry(drawing.points, drawing.style, context);
			return geometry
				? [
						{ id: 'p1', ...geometry.anchors[0] },
						{ id: 'p2', ...geometry.anchors[1] }
					]
				: [];
		}
		case 'rectangle': {
			const geometry = resolveRectangleGeometry(drawing.points, context);
			return geometry ? getRectangleHandles(geometry) : [];
		}
	}
}

function isPointOnDrawingBorder(
	x: number,
	y: number,
	drawing: Drawing,
	context: DrawingProjectionContext
): boolean {
	switch (drawing.type) {
		case 'horizontal_line': {
			if (x < 0 || y < 0 || x > context.layout.plotWidth || y > context.layout.plotHeight)
				return false;
			const geometry = resolveHorizontalLineGeometry(drawing.points, context);
			if (!geometry) return false;
			const tolerance = Math.max(BORDER_HIT_TOLERANCE_PX, drawing.style.lineWidth / 2 + 4);
			return Math.abs(y - geometry.y) <= tolerance;
		}
		case 'ray': {
			if (x < 0 || y < 0 || x > context.layout.plotWidth || y > context.layout.plotHeight)
				return false;
			const geometry = resolveRayGeometry(drawing.points, context);
			if (!geometry) return false;
			const [a, b] = geometry.segment;
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const squared = dx * dx + dy * dy;
			const t =
				squared === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared));
			return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) <= BORDER_HIT_TOLERANCE_PX;
		}
		case 'fibonacci_retracement': {
			const geometry = resolveFibonacciGeometry(drawing.points, drawing.style, context);
			if (!geometry) return false;
			if (
				geometry.levels.some(
					(level) =>
						Math.hypot(Math.max(geometry.left - x, 0, x - geometry.right), y - level.y) <=
						BORDER_HIT_TOLERANCE_PX
				)
			)
				return true;
			if (!drawing.style.showTrendline) return false;
			const [a, b] = geometry.anchors;
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const lengthSquared = dx * dx + dy * dy;
			const t =
				lengthSquared === 0
					? 0
					: Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared));
			return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) <= BORDER_HIT_TOLERANCE_PX;
		}
		case 'rectangle': {
			const geometry = resolveRectangleGeometry(drawing.points, context);
			return (
				geometry !== null &&
				isPointNearBorder(
					x,
					y,
					geometry,
					Math.max(BORDER_HIT_TOLERANCE_PX, drawing.style.borderWidth / 2 + 4)
				)
			);
		}
	}
}

function isPointInDrawing(
	x: number,
	y: number,
	drawing: Drawing,
	context: DrawingProjectionContext
): boolean {
	switch (drawing.type) {
		case 'horizontal_line':
		case 'ray':
			return false;
		case 'fibonacci_retracement': {
			const geometry = resolveFibonacciGeometry(drawing.points, drawing.style, context);
			return geometry !== null && isPointInInterior(x, y, geometry);
		}
		case 'rectangle': {
			const geometry = resolveRectangleGeometry(drawing.points, context);
			return geometry !== null && isPointInInterior(x, y, geometry);
		}
	}
}

export function createDrawingDraft(
	type: DrawingType,
	point: DrawingPoint,
	style: DrawingDraft['style']
): DrawingDraft {
	switch (type) {
		case 'horizontal_line': {
			const validated = validateHorizontalLineStyle(style);
			if (!validated.ok) throw new Error(validated.error);
			return { type, points: [{ ...point }], style: validated.value };
		}
		case 'ray': {
			const validated = validateRayStyle(style);
			if (!validated.ok) throw new Error(validated.error);
			return { type, points: [{ ...point }, { ...point }], style: validated.value };
		}
		case 'fibonacci_retracement': {
			const validated = validateFibonacciRetracementStyle(style);
			if (!validated.ok) throw new Error(validated.error);
			return { type, points: [{ ...point }, { ...point }], style: validated.value };
		}
		case 'rectangle': {
			const validated = validateRectangleStyle(style);
			if (!validated.ok) throw new Error(validated.error);
			return { type, points: [{ ...point }, { ...point }], style: validated.value };
		}
	}
}

export function updateDrawingDraft(draft: DrawingDraft, point: DrawingPoint): DrawingDraft {
	switch (draft.type) {
		case 'horizontal_line':
			return { ...draft, points: [{ ...point }] };
		case 'ray':
		case 'fibonacci_retracement':
			return { ...draft, points: [{ ...draft.points[0] }, { ...point }] };
		case 'rectangle':
			return {
				...draft,
				points: [{ ...draft.points[0] }, { ...point }],
				style: { ...draft.style }
			};
	}
}

export interface DrawingMove {
	deltaSlots: number;
	initialSlots: [number, number];
	startPrice: number;
	currentPrice: number;
}

export function moveDrawingPoints(
	drawing: Drawing,
	move: DrawingMove,
	context: DrawingProjectionContext
): Drawing['points'] {
	switch (drawing.type) {
		case 'horizontal_line': {
			const { priceScale } = context;
			const basePrice = drawing.points[0].price;
			if (priceScale.mode === 'log') {
				const ratio = Math.max(move.currentPrice / move.startPrice, MIN_DRAWING_PRICE / basePrice);
				return [
					{
						time: drawing.points[0].time,
						price: Math.max(MIN_DRAWING_PRICE, basePrice * ratio)
					}
				];
			}
			const nextPrice = basePrice + (move.currentPrice - move.startPrice);
			return [
				{
					time: drawing.points[0].time,
					price: nextPrice === 0 ? 0 : nextPrice
				}
			];
		}
		case 'ray':
		case 'fibonacci_retracement':
		case 'rectangle': {
			const { points } = drawing;
			const { candles, timeframe, priceScale } = context;
			const time0 =
				move.deltaSlots === 0
					? points[0].time
					: (indexToTimestamp(move.initialSlots[0] + move.deltaSlots, candles, timeframe) ??
						points[0].time);
			const time1 =
				move.deltaSlots === 0
					? points[1].time
					: (indexToTimestamp(move.initialSlots[1] + move.deltaSlots, candles, timeframe) ??
						points[1].time);
			if (priceScale.mode === 'log') {
				const lowestPrice = Math.min(points[0].price, points[1].price);
				// Constrain the shared transform so reaching the floor preserves the Drawing's shape.
				const ratio = Math.max(
					move.currentPrice / move.startPrice,
					MIN_DRAWING_PRICE / lowestPrice
				);
				// Per-point guards only correct floating-point rounding at the shared boundary.
				return [
					{
						time: time0,
						price: Math.max(MIN_DRAWING_PRICE, points[0].price * ratio)
					},
					{
						time: time1,
						price: Math.max(MIN_DRAWING_PRICE, points[1].price * ratio)
					}
				];
			}
			const deltaPrice = move.currentPrice - move.startPrice;
			const price0 = points[0].price + deltaPrice;
			const price1 = points[1].price + deltaPrice;
			return [
				{ time: time0, price: price0 === 0 ? 0 : price0 },
				{ time: time1, price: price1 === 0 ? 0 : price1 }
			];
		}
	}
}

/** Resize semantics belong to the Drawing type, not the pointer state machine. */
export function resizeDrawingPoints(
	drawing: Drawing,
	handle: DrawingHandleId,
	point: DrawingPoint
): Drawing['points'] {
	switch (drawing.type) {
		case 'horizontal_line':
			return [{ time: drawing.points[0].time, price: point.price }];
		case 'ray':
		case 'fibonacci_retracement':
			return handle === 'p1'
				? [{ ...point }, { ...drawing.points[1] }]
				: [{ ...drawing.points[0] }, { ...point }];
		case 'rectangle': {
			const [p0, p1] = drawing.points;
			const movesWest = handle === 'nw' || handle === 'w' || handle === 'sw';
			const movesEast = handle === 'ne' || handle === 'e' || handle === 'se';
			const movesNorth = handle === 'nw' || handle === 'n' || handle === 'ne';
			const movesSouth = handle === 'sw' || handle === 's' || handle === 'se';
			return [
				{
					time: movesWest ? point.time : Math.min(p0.time, p1.time),
					price: movesNorth ? point.price : Math.max(p0.price, p1.price)
				},
				{
					time: movesEast ? point.time : Math.max(p0.time, p1.time),
					price: movesSouth ? point.price : Math.min(p0.price, p1.price)
				}
			];
		}
	}
}

export interface HitTestDrawingsOptions {
	lockAllDrawings?: boolean;
	includeUnselectedInterior?: boolean;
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

export function getHandleCursor(handle: DrawingHandleId): string {
	switch (handle) {
		case 'p1':
		case 'p2':
			return 'move';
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
 * 2. Drawing borders or enabled Fibonacci level lines and visible trendlines
 * 3. Selected Drawing's interior — or any Drawing's interior in reverse z-order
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

	const selected = drawings.find((drawing) => drawing.id === selectedDrawingId);
	// Selected handles outrank every Drawing body, including higher z-order Drawings.
	if (selected) {
		for (const handle of getDrawingHandles(selected, {
			...context,
			lockAllDrawings: options?.lockAllDrawings ?? context.lockAllDrawings
		})) {
			if (Math.hypot(x - handle.x, y - handle.y) <= HANDLE_HIT_RADIUS_PX) {
				return { kind: 'handle', drawingId: selected.id, handle: handle.id };
			}
		}
	}

	// All borders outrank interiors; do not combine these reverse z-order passes.
	for (let i = drawings.length - 1; i >= 0; i--) {
		const drawing = drawings[i];
		if (isPointOnDrawingBorder(x, y, drawing, context)) {
			return { kind: 'border', drawingId: drawing.id };
		}
	}

	for (let i = drawings.length - 1; i >= 0; i--) {
		const drawing = drawings[i];
		const canHitInterior =
			options?.includeUnselectedInterior ||
			drawing.id === selectedDrawingId ||
			drawing.locked ||
			options?.lockAllDrawings ||
			context.lockAllDrawings;
		if (canHitInterior && isPointInDrawing(x, y, drawing, context))
			return { kind: 'interior', drawingId: drawing.id };
	}

	return null;
}

export function drawDrawings(ctx: CanvasRenderingContext2D, state: ChartRenderState): void {
	const { drawings, draftDrawing } = state;
	if (drawings.length === 0 && !draftDrawing) return;

	ctx.save();
	for (const drawing of drawings) {
		drawDrawing(ctx, drawing, state);
	}
	if (draftDrawing) {
		drawDrawing(ctx, draftDrawing, state);
	}
	ctx.restore();
}

function drawDrawing(
	ctx: CanvasRenderingContext2D,
	drawing: Drawing | DrawingDraft,
	state: ChartRenderState
): void {
	switch (drawing.type) {
		case 'horizontal_line': {
			const geometry = resolveHorizontalLineGeometry(drawing.points, state);
			if (!geometry) return;
			const { color, opacity, lineWidth, lineStyle } = drawing.style;
			ctx.save();
			ctx.strokeStyle = hexToRgba(color, opacity);
			ctx.lineWidth = lineWidth;
			ctx.setLineDash(lineStyle === 'dashed' ? [6, 4] : lineStyle === 'dotted' ? [2, 3] : []);
			ctx.beginPath();
			ctx.moveTo(geometry.left, geometry.y);
			ctx.lineTo(geometry.right, geometry.y);
			ctx.stroke();
			ctx.restore();
			return;
		}
		case 'ray': {
			const geometry = resolveRayGeometry(drawing.points, state);
			if (!geometry) return;
			const { color, opacity, lineWidth, lineStyle } = drawing.style;
			ctx.save();
			ctx.strokeStyle = hexToRgba(color, opacity);
			ctx.fillStyle = hexToRgba(color, opacity);
			ctx.lineWidth = lineWidth;
			ctx.setLineDash(lineStyle === 'dashed' ? [6, 4] : lineStyle === 'dotted' ? [2, 3] : []);
			ctx.beginPath();
			if (geometry.collapsed) {
				ctx.arc(geometry.anchors[0].x, geometry.anchors[0].y, HANDLE_RADIUS_PX, 0, Math.PI * 2);
				ctx.fill();
			} else {
				ctx.moveTo(geometry.segment[0].x, geometry.segment[0].y);
				ctx.lineTo(geometry.segment[1].x, geometry.segment[1].y);
				ctx.stroke();
			}
			ctx.restore();
			return;
		}
		case 'fibonacci_retracement':
			drawFibonacciRetracement(ctx, drawing, state);
			return;
		case 'rectangle':
			drawSingleRectangle(ctx, drawing.points, drawing.style, state);
			return;
	}
}

function drawFibonacciRetracement(
	ctx: CanvasRenderingContext2D,
	drawing: Extract<Drawing | DrawingDraft, { type: 'fibonacci_retracement' }>,
	state: ChartRenderState
): void {
	const { style } = drawing;
	const geometry = resolveFibonacciGeometry(drawing.points, style, state);
	if (!geometry) return;
	const { left, right, width, anchors, levels } = geometry;
	if (right < 0 || left > state.layout.plotWidth) return;
	ctx.save();
	const sorted = [...levels].sort((a, b) => a.ratio - b.ratio);
	if (style.backgroundOpacity > 0) {
		for (let i = 1; i < sorted.length; i++) {
			const lower = sorted[i - 1];
			const upper = sorted[i];
			ctx.fillStyle = hexToRgba(lower.color, style.backgroundOpacity);
			ctx.fillRect(left, Math.min(lower.y, upper.y), width, Math.abs(upper.y - lower.y));
		}
	}
	ctx.lineWidth = style.lineWidth;
	ctx.setLineDash([]);
	ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
	ctx.textBaseline = 'bottom';
	ctx.textAlign = style.labelAlign;
	for (const level of levels) {
		ctx.strokeStyle = level.color;
		ctx.beginPath();
		ctx.moveTo(left, level.y);
		ctx.lineTo(right, level.y);
		ctx.stroke();
		if (style.showLabels) {
			const ratio =
				style.labelFormat === 'percent'
					? `${Number((level.ratio * 100).toFixed(8))}%`
					: String(level.ratio);
			const label = style.showPrices
				? `${ratio} (${formatPrice(level.price, state.priceDecimals, state.assetClass)})`
				: ratio;
			let x = style.labelAlign === 'left' ? left + 4 : right - 4;
			if (style.extendLeft || style.extendRight) {
				const textWidth = ctx.measureText(label).width;
				x =
					style.labelAlign === 'left'
						? Math.max(4, Math.min(state.layout.plotWidth - textWidth - 4, x))
						: Math.min(state.layout.plotWidth - 4, Math.max(textWidth + 4, x));
			}
			ctx.fillStyle = level.color;
			ctx.fillText(label, x, level.y - 2);
		}
	}
	if (style.showTrendline) {
		ctx.strokeStyle = style.singleColor;
		ctx.setLineDash([5, 4]);
		ctx.beginPath();
		ctx.moveTo(anchors[0].x, anchors[0].y);
		ctx.lineTo(anchors[1].x, anchors[1].y);
		ctx.stroke();
	}
	ctx.restore();
}

export function drawHorizontalLinePriceBadges(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme
): void {
	const { layout, drawings } = state;
	const badgeWidth = Math.max(0, layout.priceScaleWidth - 1);
	if (badgeWidth <= 0 || layout.plotHeight <= 0 || drawings.length === 0) return;

	const badgeHeight = 20;
	const badgeX = layout.plotWidth + 1;

	ctx.save();
	ctx.font = `600 ${theme.fontSize}px ${theme.fontFamily}`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';

	for (const drawing of drawings) {
		if (drawing.type !== 'horizontal_line' || !drawing.style.showPriceLabel) continue;
		const geometry = resolveHorizontalLineGeometry(drawing.points, state);
		if (!geometry) continue;

		const badgeY = Math.max(
			0,
			Math.min(layout.plotHeight - badgeHeight, Math.round(geometry.y - badgeHeight / 2))
		);
		const bgColor = drawing.style.color;
		const textColor = getLastPriceBadgeInk(bgColor).primary;
		const label = formatPrice(drawing.points[0].price, state.priceDecimals, state.assetClass);

		ctx.fillStyle = bgColor;
		ctx.fillRect(badgeX, badgeY, badgeWidth, badgeHeight);

		ctx.fillStyle = textColor;
		ctx.fillText(label, layout.plotWidth + 6, badgeY + badgeHeight / 2);
	}

	ctx.restore();
}

/**
 * Draws the type-specific selection overlay for the selected Drawing
 * on top of Candles (and before crosshair lines).
 */
export function drawSelectedDrawingOverlay(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState
): void {
	const { selectedDrawingId, drawings } = state;
	if (selectedDrawingId === null) return;

	const selected = drawings.find((d) => d.id === selectedDrawingId);
	if (!selected) return;
	switch (selected.type) {
		case 'horizontal_line':
		case 'ray':
		case 'fibonacci_retracement':
			ctx.save();
			if (selected.locked || state.lockAllDrawings) {
				const geometry = resolveDrawingGeometry(selected, state);
				if (geometry) {
					ctx.strokeStyle = 'rgba(255,255,255,0.85)';
					ctx.lineWidth = 1;
					ctx.setLineDash([4, 3]);
					ctx.strokeRect(geometry.left, geometry.top, geometry.width, geometry.height);
				}
			}
			ctx.fillStyle = '#ffffff';
			ctx.strokeStyle = '#2962ff';
			ctx.lineWidth = 1.5;
			ctx.setLineDash([]);
			for (const handle of getDrawingHandles(selected, state)) {
				ctx.beginPath();
				ctx.arc(handle.x, handle.y, HANDLE_RADIUS_PX, 0, Math.PI * 2);
				ctx.fill();
				ctx.stroke();
			}
			ctx.restore();
			return;
		case 'rectangle':
			drawRectangleSelectionOverlay(ctx, selected, state);
			return;
	}
}

function drawRectangleSelectionOverlay(
	ctx: CanvasRenderingContext2D,
	selected: RectangleDrawing,
	state: ChartRenderState
): void {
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
	const handles = selected.locked || state.lockAllDrawings ? [] : getRectangleHandles(geom);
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
