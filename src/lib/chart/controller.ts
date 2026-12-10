import {
	DEFAULT_RECTANGLE_STYLE,
	type Drawing,
	type DrawingDraft,
	type DrawingPoint,
	type DrawingTool,
	type RectangleDraft,
	type RectangleDrawing,
	type RectanglePoints,
	type RectangleStyle
} from '#lib/types/drawings.ts';
import type { Candle, Timeframe } from '#lib/types/market.ts';
import { resolveCrosshair, type CrosshairPointer } from './crosshair';
import {
	hitTestDrawings,
	indexToTimestamp,
	MIN_DRAWING_PRICE,
	resolveRectangleGeometry,
	timestampToIndex,
	type DrawingHitResult,
	type DrawingProjectionContext,
	type HitTestDrawingsOptions,
	type RectangleGeometry,
	type RectangleHandleId
} from './drawings';
import { resolveLastPrice } from './lastPrice';
import {
	computePriceTicks,
	fitPriceRange,
	fitPriceRangeCenteredOnPrice,
	priceToY,
	yToPrice
} from './priceScale';
import { computeTimeTicks, getVisibleIndexRange, indexToX, xToIndex } from './timeScale';
import type { TimezoneMode } from './timezone';
import type {
	ChartLayout,
	ChartRenderState,
	PriceScaleMode,
	PriceScaleState,
	Viewport
} from './types';

function findAnchorIndexForTimestamp(candles: readonly Candle[], targetTimestamp: number): number {
	if (candles.length === 0) return 0;
	if (targetTimestamp <= candles[0].openTime) return 0;
	const lastIdx = candles.length - 1;
	if (targetTimestamp >= candles[lastIdx].openTime) return lastIdx;

	let lo = 0;
	let hi = lastIdx;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const midTime = candles[mid].openTime;
		if (midTime === targetTimestamp) return mid;
		if (midTime < targetTimestamp) {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return Math.max(0, hi);
}

export const DEFAULT_RIGHT_OFFSET_SLOTS = 8;
export const DEFAULT_CANDLE_STEP_PX = 10;
export const MIN_CANDLE_STEP_PX = 2;
export const MAX_CANDLE_STEP_PX = 120;
export const DEFAULT_PRICE_SCALE_WIDTH = 76;
export const DEFAULT_TIME_SCALE_HEIGHT = 28;
const ZOOM_DAMPING_TAU_MS = 45;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

interface DrawingMoveDragState {
	kind: 'move';
	drawingId: string;
	startSlot: number;
	startPrice: number;
	initialPoints: RectanglePoints;
	initialSlots: [number, number];
	changed: boolean;
}

interface DrawingResizeDragState {
	kind: 'resize';
	drawingId: string;
	handle: RectangleHandleId;
	initialPoints: RectanglePoints;
	leftTime: number;
	rightTime: number;
	topPrice: number;
	bottomPrice: number;
	changed: boolean;
}

type DrawingDragState = DrawingMoveDragState | DrawingResizeDragState;

export class ChartController {
	private candles: Candle[] = [];
	private layout: ChartLayout = {
		width: 0,
		height: 0,
		plotWidth: 0,
		plotHeight: 0,
		priceScaleWidth: DEFAULT_PRICE_SCALE_WIDTH,
		timeScaleHeight: DEFAULT_TIME_SCALE_HEIGHT
	};
	private viewport: Viewport = {
		rightIndex: DEFAULT_RIGHT_OFFSET_SLOTS,
		candleStep: DEFAULT_CANDLE_STEP_PX
	};
	private priceScale: PriceScaleState = {
		mode: 'linear',
		autoFit: true,
		min: 0,
		max: 100
	};
	private priceDecimals: number | undefined = undefined;
	private timezone: TimezoneMode = 'local';
	private timeframe: Timeframe = '1D';
	private nowMs: number | null = null;
	private crosshairPointer: CrosshairPointer | null = null;
	private drawings: Drawing[] = [];
	private defaultRectangleStyle: RectangleStyle = { ...DEFAULT_RECTANGLE_STYLE };
	private selectedDrawingId: string | null = null;
	private activeDrawingDrag: DrawingDragState | null = null;
	private activeTool: DrawingTool = 'pointer';
	private draftDrawing: DrawingDraft | null = null;
	private dirty = true;
	private listeners = new Set<() => void>();
	private zoomAnimation: { targetCandleStep: number; anchorX: number } | null = null;
	private centerPriceOnLastCandle = false;
	private pendingInitialPriceFit = false;

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	markDirty(): void {
		this.dirty = true;
		for (const listener of this.listeners) {
			listener();
		}
	}

	consumeDirty(): boolean {
		const wasDirty = this.dirty;
		this.dirty = false;
		return wasDirty;
	}

	setCandles(candles: Candle[]): void {
		this.candles = candles;
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = true;
		const lastIndex = Math.max(0, this.candles.length - 1);
		this.viewport = {
			rightIndex: lastIndex + DEFAULT_RIGHT_OFFSET_SLOTS,
			candleStep: DEFAULT_CANDLE_STEP_PX
		};
		if (this.candles.length > 0 && this.layout.plotWidth <= 0) {
			this.pendingInitialPriceFit = true;
		} else {
			this.pendingInitialPriceFit = false;
			const viewportRange = getVisibleIndexRange(
				this.viewport,
				this.layout.plotWidth,
				this.candles.length
			);
			const fitted = this.fitCurrentPriceRange(viewportRange);
			this.priceScale = {
				...this.priceScale,
				min: fitted.min,
				max: fitted.max
			};
		}
		this.markDirty();
	}

	setViewport(partial: Partial<Viewport>): void {
		this.centerPriceOnLastCandle = false;
		this.viewport = {
			...this.viewport,
			...partial
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	switchCandlesForTimeframe(candles: Candle[], timeframe?: Timeframe): void {
		if (timeframe) {
			this.timeframe = timeframe;
		}
		const oldCandles = this.candles;
		if (oldCandles.length === 0 || candles.length === 0) {
			this.setCandles(candles);
			return;
		}

		const oldLastIndex = oldCandles.length - 1;
		const isViewingRecent = this.viewport.rightIndex >= oldLastIndex - 1;

		this.candles = candles;
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = false;

		if (isViewingRecent) {
			const rightOffset = Math.max(0, this.viewport.rightIndex - oldLastIndex);
			const newLastIndex = candles.length - 1;
			this.viewport = {
				...this.viewport,
				rightIndex: newLastIndex + rightOffset
			};
		} else {
			const centerSlot = xToIndex(this.layout.plotWidth / 2, this.viewport, this.layout.plotWidth);
			const oldCenterIndex = Math.max(0, Math.min(oldLastIndex, Math.round(centerSlot)));
			const centerTimestamp = oldCandles[oldCenterIndex].openTime;
			const newCenterIndex = findAnchorIndexForTimestamp(candles, centerTimestamp);
			const halfPlotSlots = this.layout.plotWidth / 2 / this.viewport.candleStep;
			this.viewport = {
				...this.viewport,
				rightIndex: newCenterIndex + halfPlotSlots - 0.5
			};
		}

		this.updateAutoPriceScale();
		this.markDirty();
	}

	updateCandlesLive(candles: Candle[]): void {
		if (this.candles.length === 0) {
			this.setCandles(candles);
			return;
		}
		const oldLastIndex = this.candles.length - 1;
		const addedSlots = candles.length - this.candles.length;
		const isViewingRightEdge = this.viewport.rightIndex >= oldLastIndex - 1;

		this.candles = candles;
		if (addedSlots > 0 && isViewingRightEdge) {
			this.viewport = {
				...this.viewport,
				rightIndex: this.viewport.rightIndex + addedSlots
			};
		}

		this.updateAutoPriceScale();
		this.markDirty();
	}

	setNowMs(nowMs: number): void {
		if (this.nowMs === nowMs) return;
		this.nowMs = nowMs;
		this.markDirty();
	}

	setPriceDecimals(decimals: number | undefined): void {
		if (this.priceDecimals === decimals) return;
		this.priceDecimals = decimals;
		this.markDirty();
	}

	setTimezone(timezone: TimezoneMode): void {
		if (this.timezone === timezone) return;
		this.timezone = timezone;
		this.markDirty();
	}

	setTimeframe(timeframe: Timeframe): void {
		if (this.timeframe === timeframe) return;
		this.timeframe = timeframe;
		this.markDirty();
	}

	setCrosshairPointer(x: number, y: number): void {
		this.crosshairPointer = { x, y };
		this.markDirty();
	}

	clearCrosshair(): void {
		if (this.crosshairPointer === null) return;
		this.crosshairPointer = null;
		this.markDirty();
	}

	setDrawings(drawings: Drawing[]): void {
		this.drawings = drawings;
		if (this.selectedDrawingId !== null && !drawings.some((d) => d.id === this.selectedDrawingId)) {
			this.selectedDrawingId = null;
		}
		if (
			this.activeDrawingDrag !== null &&
			!drawings.some((d) => d.id === this.activeDrawingDrag?.drawingId)
		) {
			this.activeDrawingDrag = null;
		}
		this.markDirty();
	}

	getSelectedDrawingId(): string | null {
		return this.selectedDrawingId;
	}

	setSelectedDrawingId(drawingId: string | null): boolean {
		const nextId =
			drawingId !== null && this.drawings.some((d) => d.id === drawingId) ? drawingId : null;
		if (this.selectedDrawingId === nextId) return false;
		this.selectedDrawingId = nextId;
		this.markDirty();
		return true;
	}

	private getProjectionContext(): DrawingProjectionContext {
		return {
			candles: this.candles,
			timeframe: this.timeframe,
			viewport: this.viewport,
			priceScale: this.priceScale,
			layout: this.layout
		};
	}

	private updateRectangle(
		drawingId: string,
		updater: (drawing: RectangleDrawing) => RectangleDrawing
	): boolean {
		const index = this.drawings.findIndex((d) => d.id === drawingId);
		if (index < 0) return false;
		const drawing = this.drawings[index];
		if (!drawing || drawing.type !== 'rectangle') return false;

		const updated = this.drawings.slice();
		updated[index] = updater(drawing);
		this.drawings = updated;
		this.markDirty();
		return true;
	}

	getDrawingGeometry(drawingId: string): RectangleGeometry | null {
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing || drawing.type !== 'rectangle') return null;
		return resolveRectangleGeometry(drawing.points, this.getProjectionContext());
	}

	updateDrawingStyle(drawingId: string, style: RectangleStyle): boolean {
		return this.updateRectangle(drawingId, (drawing) => ({
			...drawing,
			style: { ...style }
		}));
	}

	updateDrawingPoints(drawingId: string, points: RectanglePoints): boolean {
		return this.updateRectangle(drawingId, (drawing) => ({
			...drawing,
			points: [{ ...points[0] }, { ...points[1] }]
		}));
	}

	hitTestDrawing(x: number, y: number, options?: HitTestDrawingsOptions): DrawingHitResult | null {
		return hitTestDrawings(
			x,
			y,
			this.drawings,
			this.selectedDrawingId,
			this.getProjectionContext(),
			options
		);
	}

	hasActiveDrawingDrag(): boolean {
		return this.activeDrawingDrag !== null;
	}

	startDrawingMove(drawingId: string, x: number, y: number): boolean {
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing || drawing.type !== 'rectangle') return false;
		if (this.candles.length === 0 || this.layout.plotWidth <= 0 || this.layout.plotHeight <= 0) {
			return false;
		}

		const slot0 = timestampToIndex(drawing.points[0].time, this.candles, this.timeframe);
		const slot1 = timestampToIndex(drawing.points[1].time, this.candles, this.timeframe);
		if (slot0 === null || slot1 === null) return false;

		const startSlot = Math.round(this.xToIndex(x));
		const startPrice = this.yToPrice(y);
		if (!Number.isFinite(startPrice)) return false;

		this.activeDrawingDrag = {
			kind: 'move',
			drawingId,
			startSlot,
			startPrice: Math.max(MIN_DRAWING_PRICE, startPrice),
			initialPoints: [{ ...drawing.points[0] }, { ...drawing.points[1] }],
			initialSlots: [slot0, slot1],
			changed: false
		};
		return true;
	}

	startDrawingResize(drawingId: string, handle: RectangleHandleId): boolean {
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing || drawing.type !== 'rectangle') return false;
		if (this.candles.length === 0 || this.layout.plotWidth <= 0 || this.layout.plotHeight <= 0) {
			return false;
		}

		const [p0, p1] = drawing.points;
		const leftTime = Math.min(p0.time, p1.time);
		const rightTime = Math.max(p0.time, p1.time);
		const topPrice = Math.max(p0.price, p1.price);
		const bottomPrice = Math.min(p0.price, p1.price);

		this.activeDrawingDrag = {
			kind: 'resize',
			drawingId,
			handle,
			initialPoints: [{ ...p0 }, { ...p1 }],
			leftTime,
			rightTime,
			topPrice,
			bottomPrice,
			changed: false
		};
		return true;
	}

	updateDrawingDrag(x: number, y: number): boolean {
		const drag = this.activeDrawingDrag;
		if (!drag) return false;

		let nextPoints: RectanglePoints;

		if (drag.kind === 'move') {
			const currentSlot = Math.round(this.xToIndex(x));
			const deltaSlots = currentSlot - drag.startSlot;

			const time0 =
				deltaSlots === 0
					? drag.initialPoints[0].time
					: (indexToTimestamp(drag.initialSlots[0] + deltaSlots, this.candles, this.timeframe) ??
						drag.initialPoints[0].time);
			const time1 =
				deltaSlots === 0
					? drag.initialPoints[1].time
					: (indexToTimestamp(drag.initialSlots[1] + deltaSlots, this.candles, this.timeframe) ??
						drag.initialPoints[1].time);

			const rawCurrentPrice = this.yToPrice(y);
			if (!Number.isFinite(rawCurrentPrice)) return false;

			let price0: number;
			let price1: number;
			if (this.priceScale.mode === 'log') {
				const safeCurrent = Math.max(MIN_DRAWING_PRICE, rawCurrentPrice);
				const ratio = safeCurrent / drag.startPrice;
				price0 = Math.max(MIN_DRAWING_PRICE, drag.initialPoints[0].price * ratio);
				price1 = Math.max(MIN_DRAWING_PRICE, drag.initialPoints[1].price * ratio);
			} else {
				const deltaPrice = rawCurrentPrice - drag.startPrice;
				price0 = Math.max(MIN_DRAWING_PRICE, drag.initialPoints[0].price + deltaPrice);
				price1 = Math.max(MIN_DRAWING_PRICE, drag.initialPoints[1].price + deltaPrice);
			}

			nextPoints = [
				{ time: time0, price: price0 },
				{ time: time1, price: price1 }
			];
		} else {
			const pointerSlot = Math.round(this.xToIndex(x));
			const pointerTime = indexToTimestamp(pointerSlot, this.candles, this.timeframe);
			const rawPointerPrice = this.yToPrice(y);
			if (pointerTime === null || !Number.isFinite(rawPointerPrice)) return false;
			const pointerPrice = Math.max(MIN_DRAWING_PRICE, rawPointerPrice);

			const movesWest = drag.handle === 'nw' || drag.handle === 'w' || drag.handle === 'sw';
			const movesEast = drag.handle === 'ne' || drag.handle === 'e' || drag.handle === 'se';
			const movesNorth = drag.handle === 'nw' || drag.handle === 'n' || drag.handle === 'ne';
			const movesSouth = drag.handle === 'sw' || drag.handle === 's' || drag.handle === 'se';

			const nextTimeA = movesWest ? pointerTime : drag.leftTime;
			const nextTimeB = movesEast ? pointerTime : drag.rightTime;
			const nextPriceA = movesNorth ? pointerPrice : drag.topPrice;
			const nextPriceB = movesSouth ? pointerPrice : drag.bottomPrice;

			nextPoints = [
				{ time: nextTimeA, price: nextPriceA },
				{ time: nextTimeB, price: nextPriceB }
			];
		}

		const pointsChanged =
			nextPoints[0].time !== drag.initialPoints[0].time ||
			nextPoints[1].time !== drag.initialPoints[1].time ||
			Math.abs(nextPoints[0].price - drag.initialPoints[0].price) > 1e-12 ||
			Math.abs(nextPoints[1].price - drag.initialPoints[1].price) > 1e-12;

		return this.updateRectangle(drag.drawingId, (target) => {
			drag.changed = pointsChanged;
			return {
				...target,
				points: nextPoints
			};
		});
	}

	commitDrawingDrag(): { id: string; points: RectanglePoints } | null {
		const drag = this.activeDrawingDrag;
		if (!drag) return null;
		this.activeDrawingDrag = null;

		if (!drag.changed) return null;
		const drawing = this.drawings.find((d) => d.id === drag.drawingId);
		if (!drawing || drawing.type !== 'rectangle') return null;

		return {
			id: drawing.id,
			points: [{ ...drawing.points[0] }, { ...drawing.points[1] }]
		};
	}

	cancelDrawingDrag(): boolean {
		const drag = this.activeDrawingDrag;
		if (!drag) return false;
		this.activeDrawingDrag = null;

		const restored = this.updateRectangle(drag.drawingId, (drawing) => ({
			...drawing,
			points: [{ ...drag.initialPoints[0] }, { ...drag.initialPoints[1] }]
		}));
		if (!restored) {
			this.markDirty();
		}
		return true;
	}

	setActiveTool(tool: DrawingTool): void {
		if (this.activeTool === tool && (tool === 'rectangle' || this.draftDrawing === null)) return;
		this.activeTool = tool;
		if (tool !== 'rectangle') {
			this.draftDrawing = null;
		} else {
			this.selectedDrawingId = null;
		}
		this.markDirty();
	}

	getActiveTool(): DrawingTool {
		return this.activeTool;
	}

	hasDraftDrawing(): boolean {
		return this.draftDrawing !== null;
	}

	pixelToDrawingPoint(x: number, y: number): DrawingPoint | null {
		if (this.candles.length === 0 || this.layout.plotWidth <= 0 || this.layout.plotHeight <= 0) {
			return null;
		}
		const slot = Math.round(this.xToIndex(x));
		const time = indexToTimestamp(slot, this.candles, this.timeframe);
		if (time === null) return null;

		const rawPrice = this.yToPrice(y);
		if (!Number.isFinite(rawPrice)) return null;
		const price = Math.max(MIN_DRAWING_PRICE, rawPrice);
		return { time, price };
	}

	setDefaultRectangleStyle(style: RectangleStyle): void {
		this.defaultRectangleStyle = { ...style };
	}

	getDefaultRectangleStyle(): RectangleStyle {
		return { ...this.defaultRectangleStyle };
	}

	startDrawingPlacement(
		x: number,
		y: number,
		style: RectangleStyle = this.defaultRectangleStyle
	): boolean {
		if (this.activeTool !== 'rectangle') return false;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return false;

		this.draftDrawing = {
			type: 'rectangle',
			points: [point, { ...point }],
			style: { ...style }
		};
		this.markDirty();
		return true;
	}

	updateDrawingPlacement(x: number, y: number): boolean {
		if (!this.draftDrawing) return false;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return false;

		this.draftDrawing = {
			...this.draftDrawing,
			points: [this.draftDrawing.points[0], point]
		};
		this.markDirty();
		return true;
	}

	commitDrawingPlacement(x: number, y: number): RectangleDraft | null {
		if (!this.draftDrawing) return null;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return null;

		const committed: RectangleDraft = {
			type: 'rectangle',
			points: [this.draftDrawing.points[0], point],
			style: { ...this.draftDrawing.style }
		};
		this.draftDrawing = null;
		this.activeTool = 'pointer';
		this.markDirty();
		return committed;
	}

	cancelDrawingPlacement(): boolean {
		if (!this.draftDrawing) return false;
		this.draftDrawing = null;
		this.markDirty();
		return true;
	}

	resize(width: number, height: number): void {
		const safeWidth = Math.max(0, width);
		const safeHeight = Math.max(0, height);
		if (safeWidth === this.layout.width && safeHeight === this.layout.height) {
			return;
		}
		this.layout = {
			width: safeWidth,
			height: safeHeight,
			plotWidth: Math.max(0, safeWidth - this.layout.priceScaleWidth),
			plotHeight: Math.max(0, safeHeight - this.layout.timeScaleHeight),
			priceScaleWidth: this.layout.priceScaleWidth,
			timeScaleHeight: this.layout.timeScaleHeight
		};
		if (this.pendingInitialPriceFit && this.layout.plotWidth > 0 && this.candles.length > 0) {
			this.pendingInitialPriceFit = false;
			const viewportRange = getVisibleIndexRange(
				this.viewport,
				this.layout.plotWidth,
				this.candles.length
			);
			const fitted = this.fitCurrentPriceRange(viewportRange);
			this.priceScale = {
				...this.priceScale,
				min: fitted.min,
				max: fitted.max
			};
		} else {
			this.updateAutoPriceScale();
		}
		this.markDirty();
	}

	resetViewport(): void {
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = true;
		this.pendingInitialPriceFit = this.candles.length > 0 && this.layout.plotWidth <= 0;
		const lastIndex = Math.max(0, this.candles.length - 1);
		this.viewport = {
			rightIndex: lastIndex + DEFAULT_RIGHT_OFFSET_SLOTS,
			candleStep: DEFAULT_CANDLE_STEP_PX
		};
		this.priceScale = {
			...this.priceScale,
			autoFit: true
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	panByPixels(deltaX: number, deltaY = 0): void {
		if (Number.isFinite(deltaY) && deltaY !== 0) {
			this.panPriceByPixels(deltaY);
		}
		if (!Number.isFinite(deltaX) || deltaX === 0 || this.viewport.candleStep <= 0) return;
		this.panBySlots(-deltaX / this.viewport.candleStep);
	}

	panPriceByPixels(deltaY: number): void {
		if (!Number.isFinite(deltaY) || deltaY === 0 || this.layout.plotHeight <= 0) return;
		const { min, max, mode } = this.priceScale;
		if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;

		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = false;

		if (mode === 'log' && min > 0) {
			const logMin = Math.log(min);
			const logMax = Math.log(max);
			const logSpan = logMax - logMin;
			let deltaLog = (deltaY / this.layout.plotHeight) * logSpan;
			const minLog = Math.log(1e-12);
			const maxLog = 700;
			if (logMin + deltaLog < minLog) {
				deltaLog = minLog - logMin;
			} else if (logMax + deltaLog > maxLog) {
				deltaLog = maxLog - logMax;
			}
			const nextMin = Math.exp(logMin + deltaLog);
			const nextMax = Math.exp(logMax + deltaLog);
			if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMax <= nextMin) return;

			this.priceScale = {
				...this.priceScale,
				autoFit: false,
				min: nextMin,
				max: nextMax
			};
		} else {
			const span = max - min;
			const deltaPrice = (deltaY / this.layout.plotHeight) * span;
			const nextMin = min + deltaPrice;
			const nextMax = max + deltaPrice;
			if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMax <= nextMin) return;

			this.priceScale = {
				...this.priceScale,
				autoFit: false,
				min: nextMin,
				max: nextMax
			};
		}

		this.markDirty();
	}

	panBySlots(deltaSlots: number): void {
		if (!Number.isFinite(deltaSlots) || deltaSlots === 0) return;
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = false;

		const nextRightIndex = this.clampRightIndex(this.viewport.rightIndex + deltaSlots);
		if (nextRightIndex === this.viewport.rightIndex) return;

		this.viewport = {
			...this.viewport,
			rightIndex: nextRightIndex
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	zoomAt(factor: number, anchorX: number): void {
		this.zoomAnimation = null;
		this.applyZoom(factor, anchorX);
	}

	zoomSmoothAt(factor: number, anchorX: number): void {
		if (!Number.isFinite(factor) || factor <= 0 || this.layout.plotWidth <= 0) return;

		const clampedAnchorX = clamp(anchorX, 0, this.layout.plotWidth);
		const baseStep = this.zoomAnimation?.targetCandleStep ?? this.viewport.candleStep;
		const targetCandleStep = clamp(baseStep * factor, MIN_CANDLE_STEP_PX, MAX_CANDLE_STEP_PX);

		if (Math.abs(targetCandleStep - this.viewport.candleStep) < 1e-4) {
			this.zoomAnimation = null;
			return;
		}

		this.zoomAnimation = { targetCandleStep, anchorX: clampedAnchorX };
		this.markDirty();
	}

	zoomTimeScaleByDrag(deltaX: number): void {
		if (!Number.isFinite(deltaX) || deltaX === 0 || this.layout.plotWidth <= 0) return;
		const factor = Math.exp(clamp(deltaX, -400, 400) * 0.006);
		this.zoomAt(factor, this.layout.plotWidth);
	}

	scalePriceByDrag(deltaY: number): void {
		if (!Number.isFinite(deltaY) || deltaY === 0) return;
		const factor = Math.exp(clamp(deltaY, -400, 400) * 0.005);
		this.scalePriceByFactor(factor);
	}

	scalePriceByFactor(factor: number): void {
		if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
		this.centerPriceOnLastCandle = false;

		const safeFactor = clamp(factor, Math.exp(-2), Math.exp(2));
		const { min, max, mode } = this.priceScale;

		if (mode === 'log' && min > 0 && max > min) {
			const logMin = Math.log(min);
			const logMax = Math.log(max);
			const logMid = (logMin + logMax) / 2;
			const halfSpan = Math.max(((logMax - logMin) / 2) * safeFactor, 1e-4);
			this.priceScale = {
				...this.priceScale,
				autoFit: false,
				min: Math.exp(logMid - halfSpan),
				max: Math.exp(logMid + halfSpan)
			};
		} else {
			const mid = (min + max) / 2;
			const halfSpan = Math.max(((max - min) / 2) * safeFactor, 1e-6);
			this.priceScale = {
				...this.priceScale,
				autoFit: false,
				min: mid - halfSpan,
				max: mid + halfSpan
			};
		}

		this.markDirty();
	}

	setAutoFit(autoFit: boolean): void {
		if (this.priceScale.autoFit === autoFit) return;
		this.priceScale = {
			...this.priceScale,
			autoFit
		};
		if (autoFit) {
			this.updateAutoPriceScale();
		}
		this.markDirty();
	}

	toggleAutoFit(): boolean {
		const next = !this.priceScale.autoFit;
		this.setAutoFit(next);
		return next;
	}

	resetPriceScale(): void {
		this.centerPriceOnLastCandle = false;
		this.priceScale = {
			...this.priceScale,
			autoFit: true
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	setPriceScaleMode(mode: PriceScaleMode): void {
		if (this.priceScale.mode === mode) return;
		this.priceScale = {
			...this.priceScale,
			mode
		};
		if (this.priceScale.autoFit) {
			this.updateAutoPriceScale();
		} else if (mode === 'log' && (this.priceScale.min <= 0 || this.priceScale.max <= 0)) {
			const viewportRange = getVisibleIndexRange(
				this.viewport,
				this.layout.plotWidth,
				this.candles.length
			);
			const fitted = fitPriceRange(this.candles, viewportRange, 0.08, 'log');
			this.priceScale = {
				...this.priceScale,
				min: fitted.min,
				max: fitted.max
			};
		}
		this.markDirty();
	}

	togglePriceScaleMode(): PriceScaleMode {
		const next: PriceScaleMode = this.priceScale.mode === 'linear' ? 'log' : 'linear';
		this.setPriceScaleMode(next);
		return next;
	}

	hasActiveAnimation(): boolean {
		return this.zoomAnimation !== null;
	}

	stepAnimation(dtMs: number): boolean {
		const anim = this.zoomAnimation;
		if (!anim) return false;

		const safeDt = clamp(Number.isFinite(dtMs) ? dtMs : 16, 1, 100);
		const currentStep = this.viewport.candleStep;
		const targetStep = anim.targetCandleStep;

		const logCurrent = Math.log(currentStep);
		const logTarget = Math.log(targetStep);
		const alpha = 1 - Math.exp(-safeDt / ZOOM_DAMPING_TAU_MS);
		const nextLog = logCurrent + (logTarget - logCurrent) * alpha;
		const nextStep = Math.exp(nextLog);

		if (Math.abs(targetStep - nextStep) < 0.01 || Math.abs(logTarget - nextLog) < 0.001) {
			this.zoomAnimation = null;
			this.applyZoom(targetStep / currentStep, anim.anchorX);
			return false;
		}

		this.applyZoom(nextStep / currentStep, anim.anchorX);
		return true;
	}

	private applyZoom(factor: number, anchorX: number): void {
		if (!Number.isFinite(factor) || factor <= 0 || this.layout.plotWidth <= 0) return;

		const clampedAnchorX = clamp(anchorX, 0, this.layout.plotWidth);
		const anchorIndex = xToIndex(clampedAnchorX, this.viewport, this.layout.plotWidth);
		const nextCandleStep = clamp(
			this.viewport.candleStep * factor,
			MIN_CANDLE_STEP_PX,
			MAX_CANDLE_STEP_PX
		);

		if (nextCandleStep === this.viewport.candleStep) return;

		this.centerPriceOnLastCandle = false;
		const nextRightIndex =
			anchorIndex + (this.layout.plotWidth - clampedAnchorX) / nextCandleStep - 0.5;

		this.viewport = {
			rightIndex: nextRightIndex,
			candleStep: nextCandleStep
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	indexToX(index: number): number {
		return indexToX(index, this.viewport, this.layout.plotWidth);
	}

	xToIndex(x: number): number {
		return xToIndex(x, this.viewport, this.layout.plotWidth);
	}

	priceToY(price: number): number {
		return priceToY(
			price,
			this.priceScale.min,
			this.priceScale.max,
			this.layout.plotHeight,
			this.priceScale.mode
		);
	}

	yToPrice(y: number): number {
		return yToPrice(
			y,
			this.priceScale.min,
			this.priceScale.max,
			this.layout.plotHeight,
			this.priceScale.mode
		);
	}

	getRenderState(): ChartRenderState {
		const viewportRange = getVisibleIndexRange(
			this.viewport,
			this.layout.plotWidth,
			this.candles.length
		);

		if (this.priceScale.autoFit) {
			const fitted = this.fitCurrentPriceRange(viewportRange);
			this.priceScale = {
				...this.priceScale,
				min: fitted.min,
				max: fitted.max
			};
		}

		const priceTicks = computePriceTicks(
			this.priceScale.min,
			this.priceScale.max,
			this.layout.plotHeight,
			48,
			this.priceScale.mode,
			this.priceDecimals
		);
		const timeTicks = computeTimeTicks(
			this.candles,
			viewportRange,
			this.viewport,
			this.layout.plotWidth,
			90,
			this.timezone,
			this.timeframe
		);
		const crosshair = resolveCrosshair({
			pointer: this.crosshairPointer,
			candles: this.candles,
			viewportRange,
			viewport: this.viewport,
			layout: this.layout,
			yToPrice: (y) => this.yToPrice(y),
			timezone: this.timezone,
			timeframe: this.timeframe,
			priceDecimals: this.priceDecimals
		});
		const lastPrice = resolveLastPrice({
			candles: this.candles,
			timeframe: this.timeframe,
			priceScale: this.priceScale,
			layout: this.layout,
			nowMs: this.nowMs ?? Date.now(),
			priceDecimals: this.priceDecimals
		});

		return {
			candles: this.candles,
			timeframe: this.timeframe,
			drawings: this.drawings,
			draftDrawing: this.draftDrawing,
			selectedDrawingId: this.selectedDrawingId,
			activeTool: this.activeTool,
			layout: this.layout,
			viewport: this.viewport,
			viewportRange,
			priceScale: this.priceScale,
			priceTicks,
			timeTicks,
			crosshair,
			lastPrice,
			timezone: this.timezone
		};
	}

	private fitCurrentPriceRange(viewportRange: { startIndex: number; endIndex: number }): {
		min: number;
		max: number;
	} {
		if (this.centerPriceOnLastCandle && this.candles.length > 0) {
			const lastCandle = this.candles[this.candles.length - 1];
			return fitPriceRangeCenteredOnPrice(
				this.candles,
				viewportRange,
				lastCandle.close,
				0.08,
				this.priceScale.mode
			);
		}
		return fitPriceRange(this.candles, viewportRange, 0.08, this.priceScale.mode);
	}

	private updateAutoPriceScale(): void {
		if (!this.priceScale.autoFit) return;
		const viewportRange = getVisibleIndexRange(
			this.viewport,
			this.layout.plotWidth,
			this.candles.length
		);
		const fitted = this.fitCurrentPriceRange(viewportRange);
		this.priceScale = {
			...this.priceScale,
			min: fitted.min,
			max: fitted.max
		};
	}

	private clampRightIndex(rightIndex: number): number {
		if (this.candles.length === 0) return rightIndex;
		const visibleSlots =
			this.layout.plotWidth > 0 && this.viewport.candleStep > 0
				? this.layout.plotWidth / this.viewport.candleStep
				: 20;
		const minRightIndex = 0.5;
		const maxRightIndex = this.candles.length - 1 + Math.max(20, visibleSlots - 1);
		return clamp(rightIndex, minRightIndex, maxRightIndex);
	}
}
