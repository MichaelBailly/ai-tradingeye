import { get } from 'svelte/store';
import { applyDrawingUpdate } from '#lib/types/drawings.ts';
import type { DrawingEditing } from '#lib/drawings/editing.ts';
import type { MagnetMode } from '#lib/chart/magnet.ts';
import { formatPrice } from '#lib/chart/priceScale.ts';
import { DEFAULT_RAY_STYLE, type RayStyle } from '#lib/types/drawings.ts';
import {
	ChartInteraction,
	type InteractionCommand,
	type InteractionResult
} from '#lib/chart/chartInteraction.ts';
import type { AppliedIndicatorSettings } from '#lib/indicators/appliedSettings.ts';
import { IndicatorStudyEngine } from '#lib/chart/indicatorStudyEngine.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type DrawingDraft,
	type DrawingTool,
	type RectangleStyle,
	type FibonacciRetracementStyle
} from '#lib/types/drawings.ts';
import type { AssetClass, Candle, Timeframe } from '#lib/types/market.ts';
import { type DrawingGeometry } from '#lib/chart/drawings.ts';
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

export class ChartController {
	private readonly interaction = new ChartInteraction(this, (type) =>
		this.getDefaultDrawingStyle(type)
	);

	private editingUnsubscribe: (() => void) | null = null;
	setEditing(editing: DrawingEditing): () => void {
		this.interaction.handle({ type: 'detach' });
		this.editingUnsubscribe?.();
		this.interaction.editing = editing;
		this.editingUnsubscribe = editing.subscribe((state) => {
			this.setDefaultRectangleStyle(state.defaultRectangleStyle);
			this.setDefaultRayStyle(state.defaultRayStyle);
			this.setDefaultFibonacciStyle(state.defaultFibonacciStyle);
			this.markDirty();
		});
		return () => {
			this.interaction.handle({ type: 'detach' });
			this.editingUnsubscribe?.();
			this.editingUnsubscribe = null;
		};
	}

	private interactionDepth = 0;
	private notificationPending = false;

	interact(
		command: InteractionCommand,
		deliver?: (result: InteractionResult) => void
	): InteractionResult {
		// Effects can synchronously publish Drawing updates. Deliver them before subscribers
		// observe selection changes, so deletion discards pending edits before deselection.
		this.interactionDepth++;
		try {
			const result = this.interaction.handle(command);
			for (const effect of result.effects) {
				if (this.editingUnsubscribe && effect.type === 'create-drawing')
					void this.interaction.editing.create(effect.draft);
				if (effect.type === 'update-drawing') {
					if (this.editingUnsubscribe)
						void this.interaction.editing.commitPoints(effect.drawingId, effect.points);
					else
						this.interaction.setDrawings(
							get(this.interaction.editing).drawings.map((d) =>
								d.id === effect.drawingId ? applyDrawingUpdate(d, { points: effect.points }) : d
							)
						);
				}
				if (this.editingUnsubscribe && effect.type === 'delete-drawing')
					void this.interaction.editing.delete(effect.drawingId);
			}
			deliver?.(result);
			return result;
		} finally {
			this.interactionDepth--;
			if (this.interactionDepth === 0 && this.notificationPending) {
				this.notificationPending = false;
				this.markDirty();
			}
		}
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

	private defaultRayStyle: RayStyle = { ...DEFAULT_RAY_STYLE };
	private defaultFibonacciStyle: FibonacciRetracementStyle = structuredClone(
		DEFAULT_FIBONACCI_RETRACEMENT_STYLE
	);
	private defaultRectangleStyle: RectangleStyle = {
		...DEFAULT_RECTANGLE_STYLE
	};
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
		if (this.interactionDepth > 0) {
			this.notificationPending = true;
			return;
		}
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
		this.interaction.handle({ type: 'detach' });
		this.studies.setCandles(candles);
		this.model.switchCandlesForTimeframe(candles, timeframe);
	}

	updateCandlesLive(candles: Candle[]): void {
		this.studies.setCandles(candles);
		this.model.updateCandlesLive(candles);
		this.interaction.refreshDrawingPreview();
		this.markDirty();
	}

	setNowMs(nowMs: number): void {
		return this.model.setNowMs(nowMs);
	}

	setShowCountdown(show: boolean): void {
		return this.model.setShowCountdown(show);
	}

	setPriceDecimals(decimals: number | undefined): void {
		return this.model.setPriceDecimals(decimals);
	}

	setAssetClass(assetClass: AssetClass | undefined): void {
		return this.model.setAssetClass(assetClass);
	}

	setTimezone(timezone: TimezoneMode): void {
		return this.model.setTimezone(timezone);
	}

	setTimeframe(timeframe: Timeframe): void {
		if (this.getRenderState().timeframe !== timeframe) this.interaction.handle({ type: 'detach' });
		return this.model.setTimeframe(timeframe);
	}

	setCrosshairPointer(x: number, y: number): void {
		return this.model.setCrosshairPointer(x, y);
	}

	clearCrosshair(): void {
		return this.model.clearCrosshair();
	}

	setLockAllDrawings(locked: boolean): void {
		this.interaction.setLockAllDrawings(locked);
	}

	setMagnetMode(mode: MagnetMode): void {
		this.interaction.setMagnetMode(mode);
	}

	setDrawings(
		drawings: Drawing[],
		identityReplacement?: { temporaryId: string; savedId: string } | null
	): void {
		this.interaction.setDrawings(drawings, identityReplacement);
	}

	getSelectedDrawingId(): string | null {
		return this.interaction.getSelectedDrawingId();
	}

	setSelectedDrawingId(drawingId: string | null): boolean {
		return this.interaction.setSelectedDrawingId(drawingId);
	}

	getDrawingGeometry(drawingId: string): DrawingGeometry | null {
		return this.interaction.getDrawingGeometry(drawingId);
	}

	updateDrawingStyle(drawingId: string, style: Drawing['style']): boolean {
		return this.interaction.updateDrawingStyle(drawingId, style);
	}

	updateDrawingPoints(drawingId: string, points: Drawing['points']): boolean {
		return this.interaction.updateDrawingPoints(drawingId, points);
	}

	setActiveTool(tool: DrawingTool): void {
		return this.interaction.setActiveTool(tool);
	}

	getActiveTool(): DrawingTool {
		return this.interaction.getActiveTool();
	}

	canCopyPaste(): boolean {
		return this.interaction.isIdle();
	}

	setDefaultRayStyle(style: RayStyle): void {
		this.defaultRayStyle = { ...style };
	}

	setDefaultFibonacciStyle(style: FibonacciRetracementStyle): void {
		this.defaultFibonacciStyle = {
			...style,
			levels: style.levels.map((level) => ({ ...level }))
		};
	}

	setDefaultRectangleStyle(style: RectangleStyle): void {
		this.defaultRectangleStyle = { ...style };
	}

	getDefaultRectangleStyle(): RectangleStyle {
		return { ...this.defaultRectangleStyle };
	}

	private getDefaultDrawingStyle(type: Exclude<DrawingTool, 'pointer'>): DrawingDraft['style'] {
		switch (type) {
			case 'ray':
				return { ...this.defaultRayStyle };
			case 'fibonacci_retracement':
				return structuredClone(this.defaultFibonacciStyle);
			case 'rectangle':
				return this.getDefaultRectangleStyle();
		}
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
		const state = this.model.getRenderState({
			bollinger: this.studies.bollinger,
			rsi: this.studies.rsi,
			drawings: this.interaction.drawings,
			draftDrawing: this.interaction.draftDrawing,
			selectedDrawingId: this.interaction.getSelectedDrawingId(),
			activeTool: this.interaction.getActiveTool()
		});
		state.lockAllDrawings = this.interaction.lockAllDrawings;
		const magnetTarget = this.interaction.getMagnetTarget(state);
		return {
			...state,
			magnetTarget,
			crosshair:
				magnetTarget && state.crosshair
					? {
							...state.crosshair,
							...magnetTarget,
							priceLabel: formatPrice(magnetTarget.price, state.priceDecimals, state.assetClass)
						}
					: state.crosshair
		};
	}
}
