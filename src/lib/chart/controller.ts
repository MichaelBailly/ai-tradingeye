import {
	ChartInteraction,
	type InteractionCommand,
	type InteractionResult
} from './chartInteraction';
import type { AppliedIndicatorSettings } from '#lib/indicators/appliedSettings.ts';
import { IndicatorStudyEngine } from '#lib/chart/indicatorStudyEngine.ts';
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
import { ViewportModel } from '#lib/chart/viewportModel.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type { ChartRenderState, PriceScaleMode, Viewport } from '#lib/chart/types.ts';

export {
	DEFAULT_RIGHT_OFFSET_SLOTS,
	DEFAULT_CANDLE_STEP_PX,
	MIN_CANDLE_STEP_PX,
	MAX_CANDLE_STEP_PX,
	DEFAULT_PRICE_SCALE_WIDTH,
	DEFAULT_TIME_SCALE_HEIGHT
} from '#lib/chart/viewportModel.ts';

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

	private readonly studies = new IndicatorStudyEngine();
	private readonly model = new ViewportModel(
		() => this.markDirty(),
		(range, mode) => this.studies.candlesWithVisibleBounds(range, mode)
	);

	applyIndicatorSettings(settings: AppliedIndicatorSettings): void {
		if (!this.studies.applySettings(settings)) return;
		this.model.refreshStudies(this.studies.isRsiVisible);
		this.markDirty();
	}

	setRsiHeightFraction(fraction: number): void {
		return this.model.setRsiHeightFraction(fraction);
	}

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
		this.studies.setCandles(candles);
		this.model.setCandles(candles);
	}

	setViewport(partial: Partial<Viewport>): void {
		return this.model.setViewport(partial);
	}

	switchCandlesForTimeframe(candles: Candle[], timeframe?: Timeframe): void {
		this.studies.setCandles(candles);
		this.model.switchCandlesForTimeframe(candles, timeframe);
	}

	updateCandlesLive(candles: Candle[]): void {
		this.studies.setCandles(candles);
		this.model.updateCandlesLive(candles);
	}

	setNowMs(nowMs: number): void {
		return this.model.setNowMs(nowMs);
	}

	setPriceDecimals(decimals: number | undefined): void {
		return this.model.setPriceDecimals(decimals);
	}

	setTimezone(timezone: TimezoneMode): void {
		return this.model.setTimezone(timezone);
	}

	setTimeframe(timeframe: Timeframe): void {
		return this.model.setTimeframe(timeframe);
	}

	setCrosshairPointer(x: number, y: number): void {
		return this.model.setCrosshairPointer(x, y);
	}

	clearCrosshair(): void {
		return this.model.clearCrosshair();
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
			candles: this.model.candles,
			timeframe: this.model.timeframe,
			viewport: this.model.viewport,
			priceScale: this.model.priceScale,
			layout: this.model.layout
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
		if (this.studies.isRsiVisible && y >= this.model.layout.plotHeight) return null;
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
		if (
			this.model.candles.length === 0 ||
			this.model.layout.plotWidth <= 0 ||
			this.model.layout.plotHeight <= 0
		) {
			return false;
		}

		const slot0 = timestampToIndex(
			drawing.points[0].time,
			this.model.candles,
			this.model.timeframe
		);
		const slot1 = timestampToIndex(
			drawing.points[1].time,
			this.model.candles,
			this.model.timeframe
		);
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
		if (
			this.model.candles.length === 0 ||
			this.model.layout.plotWidth <= 0 ||
			this.model.layout.plotHeight <= 0
		) {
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
		if (this.studies.isRsiVisible && y >= this.model.layout.plotHeight) return false;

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
		if (this.studies.isRsiVisible && y >= this.model.layout.plotHeight) return null;
		if (
			this.model.candles.length === 0 ||
			this.model.layout.plotWidth <= 0 ||
			this.model.layout.plotHeight <= 0
		) {
			return null;
		}
		const slot = Math.round(this.xToIndex(x));
		const time = indexToTimestamp(slot, this.model.candles, this.model.timeframe);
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
		return this.model.resize(width, height);
	}

	resetViewport(): void {
		return this.model.resetViewport();
	}

	panByPixels(deltaX: number, deltaY = 0): void {
		return this.model.panByPixels(deltaX, deltaY);
	}

	panPriceByPixels(deltaY: number): void {
		return this.model.panPriceByPixels(deltaY);
	}

	panBySlots(deltaSlots: number): void {
		return this.model.panBySlots(deltaSlots);
	}

	zoomAt(factor: number, anchorX: number): void {
		return this.model.zoomAt(factor, anchorX);
	}

	zoomSmoothAt(factor: number, anchorX: number): void {
		return this.model.zoomSmoothAt(factor, anchorX);
	}

	zoomTimeScaleByDrag(deltaX: number): void {
		return this.model.zoomTimeScaleByDrag(deltaX);
	}

	scalePriceByDrag(deltaY: number): void {
		return this.model.scalePriceByDrag(deltaY);
	}

	scalePriceByFactor(factor: number): void {
		return this.model.scalePriceByFactor(factor);
	}

	setAutoFit(autoFit: boolean): void {
		return this.model.setAutoFit(autoFit);
	}

	toggleAutoFit(): boolean {
		return this.model.toggleAutoFit();
	}

	resetPriceScale(): void {
		return this.model.resetPriceScale();
	}

	setPriceScaleMode(mode: PriceScaleMode): void {
		return this.model.setPriceScaleMode(mode);
	}

	togglePriceScaleMode(): PriceScaleMode {
		return this.model.togglePriceScaleMode();
	}

	hasActiveAnimation(): boolean {
		return this.model.hasActiveAnimation();
	}

	stepAnimation(dtMs: number): boolean {
		return this.model.stepAnimation(dtMs);
	}

	indexToX(index: number): number {
		return this.model.indexToX(index);
	}

	xToIndex(x: number): number {
		return this.model.xToIndex(x);
	}

	priceToY(price: number): number {
		return this.model.priceToY(price);
	}

	yToPrice(y: number): number {
		return this.model.yToPrice(y);
	}

	getRenderState(): ChartRenderState {
		return this.model.getRenderState({
			bollinger: this.studies.bollinger,
			rsi: this.studies.rsi,
			drawings: this.drawings,
			draftDrawing: this.draftDrawing,
			selectedDrawingId: this.selectedDrawingId,
			activeTool: this.activeTool
		});
	}
}
