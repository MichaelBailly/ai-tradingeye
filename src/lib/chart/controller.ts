import type { DrawingEditing } from '#lib/drawings/editing.ts';
import type { MagnetMode } from '#lib/chart/magnet.ts';
import { estimatePriceScaleStep, formatPrice } from '#lib/chart/priceScale.ts';
import {
	ChartInteraction,
	type InteractionCommand,
	type InteractionResult
} from '#lib/chart/chartInteraction.ts';
import type { AppliedIndicatorSettings } from '#lib/indicators/appliedSettings.ts';
import { IndicatorStudyEngine } from '#lib/chart/indicatorStudyEngine.ts';
import type { DrawingDraft } from '#lib/types/drawings.ts';
import type { AssetClass, Candle, Timeframe } from '#lib/types/market.ts';
import { indexToTimestamp, timestampToIndex, type DrawingGeometry } from '#lib/chart/drawings.ts';
import { ViewportModel } from '#lib/chart/viewportModel.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type { ChartRenderState, PriceScaleMode } from '#lib/chart/types.ts';

export {
	DEFAULT_RIGHT_OFFSET_SLOTS,
	DEFAULT_CANDLE_STEP_PX,
	MIN_CANDLE_STEP_PX,
	MAX_CANDLE_STEP_PX,
	DEFAULT_PRICE_SCALE_WIDTH,
	DEFAULT_TIME_SCALE_HEIGHT
} from '#lib/chart/viewportModel.ts';

export class ChartController {
	private readonly studies = new IndicatorStudyEngine();
	private readonly model = new ViewportModel(
		() => this.markDirty(),
		(range, mode) => this.studies.candlesWithVisibleBounds(range, mode)
	);
	private readonly interaction: ChartInteraction;

	constructor(editing: DrawingEditing) {
		this.interaction = new ChartInteraction(
			this.model,
			editing,
			() => this.getRenderState(),
			() => this.markDirty()
		);
		this.setEditing(editing);
	}

	private editingUnsubscribe: (() => void) | null = null;
	setEditing(editing: DrawingEditing): () => void {
		this.interaction.handle({ type: 'detach' });
		this.editingUnsubscribe?.();
		this.interaction.editing = editing;
		this.editingUnsubscribe = editing.subscribe(() => {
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
		this.interactionDepth++;
		try {
			const result = this.interaction.handle(command);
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

	applyIndicatorSettings(settings: AppliedIndicatorSettings): void {
		if (!this.studies.applySettings(settings)) return;
		this.model.refreshStudies(this.studies.isRsiVisible);
		this.markDirty();
	}

	setRsiHeightFraction(fraction: number): void {
		return this.model.setRsiHeightFraction(fraction);
	}

	private dirty = true;
	private hideVolume = false;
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

	setAdaptivePrecision(adaptive: boolean): void {
		return this.model.setAdaptivePrecision(adaptive);
	}

	setHideVolume(hideVolume: boolean): void {
		if (this.hideVolume === hideVolume) return;
		this.hideVolume = hideVolume;
		this.markDirty();
	}

	setTimezone(timezone: TimezoneMode): void {
		return this.model.setTimezone(timezone);
	}

	setTimeframe(timeframe: Timeframe): void {
		if (this.model.timeframe !== timeframe) this.interaction.handle({ type: 'detach' });
		return this.model.setTimeframe(timeframe);
	}

	setMagnetMode(mode: MagnetMode): void {
		this.interaction.setMagnetMode(mode);
	}

	getDrawingGeometry(drawingId: string): DrawingGeometry | null {
		return this.interaction.getDrawingGeometry(drawingId);
	}

	canCopyPaste(): boolean {
		return this.interaction.isIdle();
	}

	projectDrawingCopy(snapshot: DrawingDraft, offsetPx: number): DrawingDraft | null {
		const { candles, timeframe, layout, priceScale } = this.model;
		if (
			!Number.isFinite(offsetPx) ||
			candles.length === 0 ||
			layout.plotWidth <= 0 ||
			layout.plotHeight <= 0
		) {
			return null;
		}
		if (snapshot.type === 'horizontal_line') {
			const point = snapshot.points[0];
			if (!Number.isFinite(point.price) || (priceScale.mode === 'log' && point.price <= 0)) {
				return null;
			}
			const y = this.model.priceToY(point.price);
			if (!Number.isFinite(y)) return null;
			const price = this.model.yToPrice(y + offsetPx);
			if (!Number.isFinite(price) || (priceScale.mode === 'log' && price <= 0)) return null;
			return {
				...structuredClone(snapshot),
				points: [{ time: point.time, price: price === 0 ? 0 : price }]
			};
		}
		const points = snapshot.points.map((point) => {
			if (!Number.isFinite(point.price) || (priceScale.mode === 'log' && point.price <= 0)) {
				return null;
			}
			const slot = timestampToIndex(point.time, candles, timeframe);
			if (slot === null) return null;
			const time = indexToTimestamp(
				this.model.xToIndex(this.model.indexToX(slot) + offsetPx),
				candles,
				timeframe
			);
			const price = this.model.yToPrice(this.model.priceToY(point.price) + offsetPx);
			return time === null ||
				!Number.isFinite(time) ||
				time < 0 ||
				!Number.isFinite(price) ||
				(priceScale.mode === 'log' && price <= 0)
				? null
				: { time, price: price === 0 ? 0 : price };
		});
		const firstPoint = points[0];
		const secondPoint = points[1];
		if (!firstPoint || !secondPoint) return null;
		return { ...structuredClone(snapshot), points: [firstPoint, secondPoint] };
	}

	resize(width: number, height: number): void {
		return this.model.resize(width, height);
	}

	setAutoFit(autoFit: boolean): void {
		return this.model.setAutoFit(autoFit);
	}

	toggleAutoFit(): boolean {
		return this.model.toggleAutoFit();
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

	getRenderState(): ChartRenderState {
		const state = this.model.getRenderState({
			bollinger: this.studies.bollinger,
			rsi: this.studies.rsi,
			drawings: this.interaction.drawings,
			draftDrawing: this.interaction.draftDrawing,
			selectedDrawingId: this.interaction.selectedDrawingId,
			activeTool: this.interaction.activeTool
		});
		state.lockAllDrawings = this.interaction.lockAllDrawings;
		state.hideVolume = this.hideVolume;
		const magnetTarget = this.interaction.getMagnetTarget(state);
		const adaptiveStep = this.model.isAdaptivePrecision
			? estimatePriceScaleStep(state.priceScale.min, state.priceScale.max, state.layout.plotHeight)
			: undefined;
		return {
			...state,
			magnetTarget,
			crosshair:
				magnetTarget && state.crosshair
					? {
							...state.crosshair,
							...magnetTarget,
							priceLabel: formatPrice(
								magnetTarget.price,
								state.priceDecimals,
								state.assetClass,
								this.model.isAdaptivePrecision ? { adaptive: true, step: adaptiveStep } : undefined
							)
						}
					: state.crosshair
		};
	}
}
