import {
	ChartInteraction,
	type InteractionCommand,
	type InteractionResult
} from './chartInteraction';
import { normalizeRsiAppearance, RSI_APPEARANCE_ELEMENTS } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_RSI_PATTERN_SETTINGS,
	isValidAppliedRsiSettings,
	type AppliedIndicatorSettings
} from '#lib/indicators/appliedSettings.ts';
import {
	calculateBollinger,
	isValidBollingerLength,
	isValidBollingerMultiplier,
	type BollingerSettings,
	type BollingerValue
} from './bollinger';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	applyDrawingUpdate,
	type Drawing,
	type DrawingDraft,
	type DrawingPoint,
	type DrawingTool,
	type DrawingType,
	type UpdateDrawingInput,
	type RectangleStyle,
	type FibonacciRetracementStyle
} from '#lib/types/drawings.ts';
import type { Candle, Timeframe } from '#lib/types/market.ts';
import { resolveCrosshair, type CrosshairPointer } from './crosshair';
import {
	createDrawingDraft,
	moveDrawingPoints,
	updateDrawingDraft,
	resizeDrawingPoints,
	hitTestDrawings,
	indexToTimestamp,
	MIN_DRAWING_PRICE,
	resolveDrawingGeometry,
	timestampToIndex,
	type DrawingHitResult,
	type DrawingProjectionContext,
	type HitTestDrawingsOptions,
	type DrawingGeometry,
	type DrawingHandleId
} from './drawings';
import { DEFAULT_RSI_PANE_HEIGHT, clampRsiPaneHeight } from './rsiPaneHeight';
import { calculateRsi, DEFAULT_RSI_THRESHOLDS } from './rsi';
import {
	confirmedRsiTurningPoints,
	regularRsiDivergences,
	rsiFailureSwings,
	type RsiDivergence,
	type RsiFailureSwing
} from './rsiPatterns';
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
	Viewport,
	ViewportIndexSlice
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
	initialDrawing: Drawing;
	initialSlots: [number, number];
	changed: boolean;
}

interface DrawingResizeDragState {
	kind: 'resize';
	drawingId: string;
	handle: DrawingHandleId;
	initialDrawing: Drawing;
	changed: boolean;
}

type DrawingDragState = DrawingMoveDragState | DrawingResizeDragState;

export class ChartController {
	private readonly interaction = new ChartInteraction(this);

	interact(command: InteractionCommand): InteractionResult {
		return this.interaction.handle(command);
	}

	private candles: Candle[] = [];
	private bollingerEnabled = false;
	private bollingerSettings: BollingerSettings = { length: 20, multiplier: 2 };
	private bollingerValues: (BollingerValue | null)[] = [];

	private rsiEnabled = false;
	private rsiHeightFraction = DEFAULT_RSI_PANE_HEIGHT;
	private rsiLength = 14;
	private rsiThresholds = DEFAULT_RSI_THRESHOLDS;
	private rsiAppearance = normalizeRsiAppearance(undefined);
	private rsiSwingStrength = DEFAULT_RSI_PATTERN_SETTINGS.swingStrength;
	private rsiMaxPatternSpan = DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan;
	private divergenceEnabled = DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled;
	private failureSwingsEnabled = DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled;
	private rsiFailureSwings: RsiFailureSwing[] = [];
	private rsiDivergences: RsiDivergence[] = [];
	private rsiValues: (number | null)[] = [];

	applyIndicatorSettings({ rsi, bollinger }: AppliedIndicatorSettings): void {
		if (
			!isValidAppliedRsiSettings(rsi) ||
			!isValidBollingerLength(bollinger.length) ||
			!isValidBollingerMultiplier(bollinger.multiplier)
		)
			return;

		const thresholds = rsi.thresholds ?? DEFAULT_RSI_THRESHOLDS;
		const thresholdsChanged =
			thresholds.lower !== this.rsiThresholds.lower ||
			thresholds.upper !== this.rsiThresholds.upper;
		const appearance = normalizeRsiAppearance(rsi.appearance);
		const appearanceChanged = RSI_APPEARANCE_ELEMENTS.some(
			(key) =>
				appearance[key].color !== this.rsiAppearance[key].color ||
				appearance[key].transparency !== this.rsiAppearance[key].transparency
		);
		const swingStrength = rsi.swingStrength ?? DEFAULT_RSI_PATTERN_SETTINGS.swingStrength;
		const maxPatternSpan = rsi.maxPatternSpan ?? DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan;
		const divergenceEnabled =
			rsi.divergenceEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled;
		const failureSwingsEnabled =
			rsi.failureSwingsEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled;
		const patternsChanged =
			swingStrength !== this.rsiSwingStrength || maxPatternSpan !== this.rsiMaxPatternSpan;
		const rsiLengthChanged = rsi.length !== this.rsiLength;
		const bandsChanged =
			bollinger.length !== this.bollingerSettings.length ||
			bollinger.multiplier !== this.bollingerSettings.multiplier;
		const rsiVisibilityChanged = rsi.enabled !== this.rsiEnabled;
		if (
			!thresholdsChanged &&
			!appearanceChanged &&
			!patternsChanged &&
			divergenceEnabled === this.divergenceEnabled &&
			failureSwingsEnabled === this.failureSwingsEnabled &&
			!rsiLengthChanged &&
			!bandsChanged &&
			!rsiVisibilityChanged &&
			bollinger.enabled === this.bollingerEnabled
		)
			return;

		this.rsiThresholds = { ...thresholds };
		this.rsiAppearance = appearance;
		this.rsiEnabled = rsi.enabled;
		this.rsiLength = rsi.length;
		this.rsiSwingStrength = swingStrength;
		this.rsiMaxPatternSpan = maxPatternSpan;
		this.divergenceEnabled = divergenceEnabled;
		this.failureSwingsEnabled = failureSwingsEnabled;
		this.bollingerEnabled = bollinger.enabled;
		this.bollingerSettings = { length: bollinger.length, multiplier: bollinger.multiplier };
		if (rsiLengthChanged) this.rsiValues = calculateRsi(this.candles, this.rsiLength);
		if (rsiLengthChanged || patternsChanged || thresholdsChanged) this.recalculateRsiPatterns();
		if (bandsChanged)
			this.bollingerValues = calculateBollinger(this.candles, this.bollingerSettings);
		if (rsiVisibilityChanged) this.updatePaneLayout();
		this.markDirty();
	}

	private recalculateRsiPatterns(): void {
		const turns = confirmedRsiTurningPoints(this.candles, this.rsiValues, this.rsiSwingStrength);
		this.rsiFailureSwings = rsiFailureSwings(
			this.candles,
			this.rsiValues,
			turns,
			this.rsiThresholds,
			this.rsiMaxPatternSpan
		);
		this.rsiDivergences = regularRsiDivergences(this.candles, turns, this.rsiMaxPatternSpan);
	}

	setRsiHeightFraction(fraction: number): void {
		if (!Number.isFinite(fraction)) return;
		const next = clampRsiPaneHeight(fraction);
		if (next === this.rsiHeightFraction) return;
		this.rsiHeightFraction = next;
		this.updatePaneLayout();
		this.markDirty();
	}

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
	private defaultFibonacciStyle: FibonacciRetracementStyle = structuredClone(
		DEFAULT_FIBONACCI_RETRACEMENT_STYLE
	);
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
		this.rsiValues = calculateRsi(candles, this.rsiLength);
		this.recalculateRsiPatterns();
		this.bollingerValues = calculateBollinger(candles, this.bollingerSettings);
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
			this.applyFittedPriceRange();
		}
		this.markDirty();
	}

	setViewport(partial: Partial<Viewport>): void {
		this.clearInitialFraming();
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
		this.rsiValues = calculateRsi(candles, this.rsiLength);
		this.recalculateRsiPatterns();
		this.bollingerValues = calculateBollinger(candles, this.bollingerSettings);
		this.zoomAnimation = null;
		this.clearInitialFraming();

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
		this.rsiValues = calculateRsi(candles, this.rsiLength);
		this.recalculateRsiPatterns();
		this.bollingerValues = calculateBollinger(candles, this.bollingerSettings);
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

	setDrawings(
		drawings: Drawing[],
		identityReplacement?: { temporaryId: string; savedId: string } | null
	): void {
		const drag = this.activeDrawingDrag;
		const previousId = drag?.drawingId;
		if (identityReplacement) {
			const { temporaryId, savedId } = identityReplacement;
			if (this.selectedDrawingId === temporaryId) this.selectedDrawingId = savedId;
			if (drag?.drawingId === temporaryId) {
				drag.drawingId = savedId;
				drag.initialDrawing = { ...drag.initialDrawing, id: savedId };
			}
		}
		// Pointer previews live in the geometry controller until pointerup. A save
		// or style publication must not replace the coordinates under an active drag.
		const preview = this.drawings.find((d) => d.id === previousId);
		this.drawings =
			drag && preview
				? drawings.map((d) => (d.id === drag.drawingId ? { ...d, points: preview.points } : d))
				: drawings;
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

	private updateDrawing(drawingId: string, update: UpdateDrawingInput): boolean {
		const index = this.drawings.findIndex((drawing) => drawing.id === drawingId);
		if (index < 0) return false;
		const updated = this.drawings.slice();
		updated[index] = applyDrawingUpdate(this.drawings[index], update);
		this.drawings = updated;
		this.markDirty();
		return true;
	}

	getDrawingGeometry(drawingId: string): DrawingGeometry | null {
		const drawing = this.drawings.find((drawing) => drawing.id === drawingId);
		return drawing ? resolveDrawingGeometry(drawing, this.getProjectionContext()) : null;
	}

	updateDrawingStyle(drawingId: string, style: Drawing['style']): boolean {
		return this.updateDrawing(drawingId, { style });
	}

	updateDrawingPoints(drawingId: string, points: Drawing['points']): boolean {
		return this.updateDrawing(drawingId, { points });
	}

	hitTestDrawing(x: number, y: number, options?: HitTestDrawingsOptions): DrawingHitResult | null {
		if (this.rsiEnabled && y >= this.layout.plotHeight) return null;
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
		if (!drawing) return false;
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
			initialDrawing: applyDrawingUpdate(drawing, { points: drawing.points }),
			drawingId,
			startSlot,
			startPrice: Math.max(MIN_DRAWING_PRICE, startPrice),
			initialSlots: [slot0, slot1],
			changed: false
		};
		return true;
	}

	startDrawingResize(drawingId: string, handle: DrawingHandleId): boolean {
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing) return false;
		if (this.candles.length === 0 || this.layout.plotWidth <= 0 || this.layout.plotHeight <= 0) {
			return false;
		}

		this.activeDrawingDrag = {
			kind: 'resize',
			drawingId,
			handle,
			initialDrawing: applyDrawingUpdate(drawing, { points: drawing.points }),
			changed: false
		};
		return true;
	}

	updateDrawingDrag(x: number, y: number): boolean {
		const drag = this.activeDrawingDrag;
		if (!drag) return false;
		if (this.rsiEnabled && y >= this.layout.plotHeight) return false;

		let nextPoints: Drawing['points'];

		if (drag.kind === 'move') {
			const currentSlot = Math.round(this.xToIndex(x));
			const deltaSlots = currentSlot - drag.startSlot;

			const rawCurrentPrice = this.yToPrice(y);
			if (!Number.isFinite(rawCurrentPrice)) return false;
			nextPoints = moveDrawingPoints(
				drag.initialDrawing,
				{
					deltaSlots,
					initialSlots: drag.initialSlots,
					startPrice: drag.startPrice,
					currentPrice: rawCurrentPrice
				},
				this.getProjectionContext()
			);
		} else {
			const point = this.pixelToDrawingPoint(x, y);
			if (!point) return false;
			nextPoints = resizeDrawingPoints(drag.initialDrawing, drag.handle, point);
		}

		const pointsChanged =
			nextPoints[0].time !== drag.initialDrawing.points[0].time ||
			nextPoints[1].time !== drag.initialDrawing.points[1].time ||
			Math.abs(nextPoints[0].price - drag.initialDrawing.points[0].price) > 1e-12 ||
			Math.abs(nextPoints[1].price - drag.initialDrawing.points[1].price) > 1e-12;

		drag.changed = pointsChanged;
		return this.updateDrawing(drag.drawingId, { points: nextPoints });
	}

	commitDrawingDrag(): { id: string; points: Drawing['points'] } | null {
		const drag = this.activeDrawingDrag;
		if (!drag) return null;
		this.activeDrawingDrag = null;

		if (!drag.changed) return null;
		const drawing = this.drawings.find((d) => d.id === drag.drawingId);
		if (!drawing) return null;

		return {
			id: drawing.id,
			points: [{ ...drawing.points[0] }, { ...drawing.points[1] }]
		};
	}

	cancelDrawingDrag(): boolean {
		const drag = this.activeDrawingDrag;
		if (!drag) return false;
		this.activeDrawingDrag = null;

		const restored = this.updateDrawing(drag.drawingId, { points: drag.initialDrawing.points });
		if (!restored) {
			this.markDirty();
		}
		return true;
	}

	setActiveTool(tool: DrawingTool): void {
		if (this.activeTool === tool && (tool !== 'pointer' || this.draftDrawing === null)) return;
		this.activeTool = tool;
		if (this.draftDrawing?.type !== tool) this.draftDrawing = null;
		if (tool !== 'pointer') this.selectedDrawingId = null;
		this.markDirty();
	}

	getActiveTool(): DrawingTool {
		return this.activeTool;
	}

	hasDraftDrawing(): boolean {
		return this.draftDrawing !== null;
	}

	pixelToDrawingPoint(x: number, y: number): DrawingPoint | null {
		if (this.rsiEnabled && y >= this.layout.plotHeight) return null;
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

	setDefaultFibonacciStyle(style: FibonacciRetracementStyle): void {
		this.defaultFibonacciStyle = { ...style, levels: style.levels.map((level) => ({ ...level })) };
	}

	setDefaultRectangleStyle(style: RectangleStyle): void {
		this.defaultRectangleStyle = { ...style };
	}

	getDefaultRectangleStyle(): RectangleStyle {
		return { ...this.defaultRectangleStyle };
	}

	private getDefaultDrawingStyle(type: DrawingType): DrawingDraft['style'] {
		switch (type) {
			case 'fibonacci_retracement':
				return structuredClone(this.defaultFibonacciStyle);
			case 'rectangle':
				return this.getDefaultRectangleStyle();
		}
	}

	startDrawingPlacement(x: number, y: number, style?: DrawingDraft['style']): boolean {
		if (this.activeTool === 'pointer') return false;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return false;

		this.draftDrawing = createDrawingDraft(
			this.activeTool,
			point,
			style ?? this.getDefaultDrawingStyle(this.activeTool)
		);
		this.markDirty();
		return true;
	}

	updateDrawingPlacement(x: number, y: number): boolean {
		if (!this.draftDrawing) return false;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return false;

		this.draftDrawing = updateDrawingDraft(this.draftDrawing, point);
		this.markDirty();
		return true;
	}

	commitDrawingPlacement(x: number, y: number): DrawingDraft | null {
		if (!this.draftDrawing) return null;
		const point = this.pixelToDrawingPoint(x, y);
		if (!point) return null;

		const committed = updateDrawingDraft(this.draftDrawing, point);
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
		this.updatePaneLayout();
		if (this.pendingInitialPriceFit && this.layout.plotWidth > 0 && this.candles.length > 0) {
			this.pendingInitialPriceFit = false;
			this.applyFittedPriceRange();
		} else {
			this.updateAutoPriceScale();
		}
		this.markDirty();
	}

	private updatePaneLayout(): void {
		const availableHeight = Math.max(0, this.layout.height - this.layout.timeScaleHeight);
		const rsiHeight = this.rsiEnabled
			? Math.min(availableHeight, this.layout.height * this.rsiHeightFraction)
			: 0;
		this.layout = { ...this.layout, plotHeight: availableHeight - rsiHeight, rsiHeight };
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
		this.clearInitialFraming();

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
		this.clearInitialFraming();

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
		this.clearInitialFraming();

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
			this.clearInitialFraming();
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
		this.clearInitialFraming();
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
			this.applyFittedPriceRange();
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

		this.clearInitialFraming();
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
			bollinger: this.bollingerEnabled
				? { ...this.bollingerSettings, values: this.bollingerValues }
				: null,
			rsi: this.rsiEnabled
				? {
						thresholds: this.rsiThresholds,
						length: this.rsiLength,
						values: this.rsiValues,
						appearance: this.rsiAppearance,
						failureSwings: this.rsiFailureSwings,
						failureSwingsEnabled: this.failureSwingsEnabled,
						divergences: this.rsiDivergences,
						divergenceEnabled: this.divergenceEnabled
					}
				: null,
			timeframe: this.timeframe,
			drawings: this.drawings,
			priceDecimals: this.priceDecimals,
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

	private clearInitialFraming(): void {
		this.centerPriceOnLastCandle = false;
		this.pendingInitialPriceFit = false;
	}

	private fitCurrentPriceRange(viewportRange: ViewportIndexSlice): { min: number; max: number } {
		const fitCandles = this.bollingerEnabled
			? this.candles.map((candle, index) => {
					if (index < viewportRange.startIndex || index > viewportRange.endIndex) return candle;
					const bands = this.bollingerValues[index];
					if (!bands) return candle;
					const prices = [candle.low, candle.high, bands.lower, bands.middle, bands.upper].filter(
						(price) => this.priceScale.mode !== 'log' || price > 0
					);
					return { ...candle, low: Math.min(...prices), high: Math.max(...prices) };
				})
			: this.candles;

		if (this.centerPriceOnLastCandle && this.candles.length > 0) {
			const lastCandle = this.candles[this.candles.length - 1];
			return fitPriceRangeCenteredOnPrice(
				fitCandles,
				viewportRange,
				lastCandle.close,
				0.08,
				this.priceScale.mode
			);
		}
		return fitPriceRange(fitCandles, viewportRange, 0.08, this.priceScale.mode);
	}

	private applyFittedPriceRange(): void {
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

	private updateAutoPriceScale(): void {
		if (!this.priceScale.autoFit) return;
		this.applyFittedPriceRange();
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
