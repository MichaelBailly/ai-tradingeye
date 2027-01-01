import { isGapCandle, type AssetClass, type Candle, type Timeframe } from '#lib/types/market.ts';
import { resolveCrosshair, type CrosshairPointer } from '#lib/chart/crosshair.ts';
import { resolveLastPrice } from '#lib/chart/lastPrice.ts';
import { DEFAULT_RSI_PANE_HEIGHT, clampRsiPaneHeight } from '#lib/chart/rsiPaneHeight.ts';
import {
	computePriceTicks,
	estimatePriceScaleStep,
	fitPriceRange,
	fitPriceRangeCenteredOnPrice,
	priceToY,
	yToPrice
} from '#lib/chart/priceScale.ts';
import {
	computeTimeTicks,
	getVisibleIndexRange,
	indexToX,
	xToIndex
} from '#lib/chart/timeScale.ts';
import type { TimezoneMode } from '#lib/chart/timezone.ts';
import type {
	ChartLayout,
	ChartRenderState,
	PriceScaleMode,
	PriceScaleState,
	Viewport,
	ViewportIndexSlice
} from '#lib/chart/types.ts';

type RenderContent = Pick<
	ChartRenderState,
	'bollinger' | 'rsi' | 'drawings' | 'draftDrawing' | 'selectedDrawingId' | 'activeTool'
>;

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

/** Internal navigation, projection and layout model. Reads never fit or publish changes. */
export class ViewportModel {
	private _layout: ChartLayout = {
		width: 0,
		height: 0,
		plotWidth: 0,
		plotHeight: 0,
		priceScaleWidth: DEFAULT_PRICE_SCALE_WIDTH,
		timeScaleHeight: DEFAULT_TIME_SCALE_HEIGHT
	};
	private _viewport: Viewport = {
		rightIndex: DEFAULT_RIGHT_OFFSET_SLOTS,
		candleStep: DEFAULT_CANDLE_STEP_PX
	};
	private _preferredPriceScaleMode: PriceScaleMode = 'linear';
	private _priceScale: PriceScaleState = {
		mode: 'linear',
		preferredMode: 'linear',
		autoFit: true,
		min: 0,
		max: 100
	};
	private priceDecimals: number | undefined = undefined;
	private assetClass: AssetClass | undefined = undefined;
	private adaptivePrecision = false;
	private timezone: TimezoneMode = 'local';
	private _timeframe: Timeframe = '1D';
	private nowMs: number | null = null;
	private showCountdown = true;
	private crosshairPointer: CrosshairPointer | null = null;
	private _candles: Candle[] = [];
	private rsiEnabled = false;
	private rsiHeightFraction = DEFAULT_RSI_PANE_HEIGHT;
	private zoomAnimation: { targetCandleStep: number; anchorX: number } | null = null;
	private centerPriceOnLastCandle = false;
	private pendingInitialPriceFit = false;

	get candles(): readonly Candle[] {
		return this._candles;
	}

	get viewport(): Readonly<Viewport> {
		return this._viewport;
	}

	get priceScale(): Readonly<PriceScaleState> {
		return this._priceScale;
	}

	get layout(): Readonly<ChartLayout> {
		return this._layout;
	}

	get timeframe(): Timeframe {
		return this._timeframe;
	}

	constructor(
		private readonly markDirty: () => void,
		private readonly candlesWithVisibleBounds: (
			range: ViewportIndexSlice,
			mode: PriceScaleMode
		) => readonly Candle[]
	) {}

	refreshStudies(rsiEnabled: boolean): void {
		this.rsiEnabled = rsiEnabled;
		this.updatePaneLayout();
		this.updateAutoPriceScale();
	}

	setRsiHeightFraction(fraction: number): void {
		if (!Number.isFinite(fraction)) return;
		const next = clampRsiPaneHeight(fraction);
		if (next === this.rsiHeightFraction) return;
		this.rsiHeightFraction = next;
		this.updatePaneLayout();
		this.updateAutoPriceScale();
		this.markDirty();
	}

	setCandles(candles: Candle[]): void {
		this._candles = candles;
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = true;
		const lastIndex = Math.max(0, this._candles.length - 1);
		this._viewport = {
			rightIndex: lastIndex + DEFAULT_RIGHT_OFFSET_SLOTS,
			candleStep: DEFAULT_CANDLE_STEP_PX
		};
		if (this._candles.length > 0 && this._layout.plotWidth <= 0) {
			this.pendingInitialPriceFit = true;
		} else {
			this.pendingInitialPriceFit = false;
			this.applyFittedPriceRange();
		}
		this.markDirty();
	}

	setViewport(partial: Partial<Viewport>): void {
		this.clearInitialFraming();
		this._viewport = {
			...this._viewport,
			...partial
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	switchCandlesForTimeframe(candles: Candle[], timeframe?: Timeframe): void {
		if (timeframe) {
			this._timeframe = timeframe;
		}
		const oldCandles = this._candles;
		if (oldCandles.length === 0 || candles.length === 0) {
			this.setCandles(candles);
			return;
		}

		const oldLastIndex = oldCandles.length - 1;
		const isViewingRecent = this._viewport.rightIndex >= oldLastIndex - 1;

		this._candles = candles;
		this.zoomAnimation = null;
		this.clearInitialFraming();

		if (isViewingRecent) {
			const rightOffset = Math.max(0, this._viewport.rightIndex - oldLastIndex);
			const newLastIndex = candles.length - 1;
			this._viewport = {
				...this._viewport,
				rightIndex: newLastIndex + rightOffset
			};
		} else {
			const centerSlot = xToIndex(
				this._layout.plotWidth / 2,
				this._viewport,
				this._layout.plotWidth
			);
			const oldCenterIndex = Math.max(0, Math.min(oldLastIndex, Math.round(centerSlot)));
			const centerTimestamp = oldCandles[oldCenterIndex].openTime;
			const newCenterIndex = findAnchorIndexForTimestamp(candles, centerTimestamp);
			const halfPlotSlots = this._layout.plotWidth / 2 / this._viewport.candleStep;
			this._viewport = {
				...this._viewport,
				rightIndex: newCenterIndex + halfPlotSlots - 0.5
			};
		}

		this.updateAutoPriceScale();
		this.markDirty();
	}

	updateCandlesLive(candles: Candle[]): void {
		if (this._candles.length === 0) {
			this.setCandles(candles);
			return;
		}
		const oldLastIndex = this._candles.length - 1;
		const addedSlots = candles.length - this._candles.length;
		const anchorIndex = Math.max(0, Math.min(oldLastIndex, Math.floor(this._viewport.rightIndex)));
		const anchorTime = this._candles[anchorIndex].openTime;
		const isViewingRightEdge = this._viewport.rightIndex >= oldLastIndex - 1;
		this._candles = candles;
		const shift =
			isViewingRightEdge && addedSlots > 0
				? addedSlots
				: findAnchorIndexForTimestamp(candles, anchorTime) - anchorIndex;
		this._viewport = { ...this._viewport, rightIndex: this._viewport.rightIndex + shift };

		this.updateAutoPriceScale();
		this.markDirty();
	}

	setNowMs(nowMs: number): void {
		if (this.nowMs === nowMs) return;
		this.nowMs = nowMs;
		this.markDirty();
	}

	setShowCountdown(show: boolean): void {
		if (this.showCountdown === show) return;
		this.showCountdown = show;
		this.markDirty();
	}

	setPriceDecimals(decimals: number | undefined): void {
		if (this.priceDecimals === decimals) return;
		this.priceDecimals = decimals;
		this.markDirty();
	}

	setAssetClass(assetClass: AssetClass | undefined): void {
		if (this.assetClass === assetClass) return;
		this.assetClass = assetClass;
		this.markDirty();
	}

	setAdaptivePrecision(adaptive: boolean): void {
		if (this.adaptivePrecision === adaptive) return;
		this.adaptivePrecision = adaptive;
		this.markDirty();
	}

	get isAdaptivePrecision(): boolean {
		return this.adaptivePrecision;
	}

	setTimezone(timezone: TimezoneMode): void {
		if (this.timezone === timezone) return;
		this.timezone = timezone;
		this.markDirty();
	}

	setTimeframe(timeframe: Timeframe): void {
		if (this._timeframe === timeframe) return;
		this._timeframe = timeframe;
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

	resize(width: number, height: number): void {
		const safeWidth = Math.max(0, width);
		const safeHeight = Math.max(0, height);
		if (safeWidth === this._layout.width && safeHeight === this._layout.height) {
			return;
		}
		this._layout = {
			width: safeWidth,
			height: safeHeight,
			plotWidth: Math.max(0, safeWidth - this._layout.priceScaleWidth),
			plotHeight: Math.max(0, safeHeight - this._layout.timeScaleHeight),
			priceScaleWidth: this._layout.priceScaleWidth,
			timeScaleHeight: this._layout.timeScaleHeight
		};
		this.updatePaneLayout();
		if (this.pendingInitialPriceFit && this._layout.plotWidth > 0 && this._candles.length > 0) {
			this.pendingInitialPriceFit = false;
			this.applyFittedPriceRange();
		} else {
			this.updateAutoPriceScale();
		}
		this.markDirty();
	}

	private updatePaneLayout(): void {
		const availableHeight = Math.max(0, this._layout.height - this._layout.timeScaleHeight);
		const rsiHeight = this.rsiEnabled
			? Math.min(availableHeight, this._layout.height * this.rsiHeightFraction)
			: 0;
		this._layout = { ...this._layout, plotHeight: availableHeight - rsiHeight, rsiHeight };
	}

	resetViewport(): void {
		this.zoomAnimation = null;
		this.centerPriceOnLastCandle = true;
		this.pendingInitialPriceFit = this._candles.length > 0 && this._layout.plotWidth <= 0;
		const lastIndex = Math.max(0, this._candles.length - 1);
		this._viewport = {
			rightIndex: lastIndex + DEFAULT_RIGHT_OFFSET_SLOTS,
			candleStep: DEFAULT_CANDLE_STEP_PX
		};
		this._priceScale = {
			...this._priceScale,
			autoFit: true
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	panByPixels(deltaX: number, deltaY = 0): void {
		if (Number.isFinite(deltaY) && deltaY !== 0) {
			this.panPriceByPixels(deltaY);
		}
		if (!Number.isFinite(deltaX) || deltaX === 0 || this._viewport.candleStep <= 0) return;
		this.panBySlots(-deltaX / this._viewport.candleStep);
	}

	panPriceByPixels(deltaY: number): void {
		if (!Number.isFinite(deltaY) || deltaY === 0 || this._layout.plotHeight <= 0) return;
		const { min, max, mode } = this._priceScale;
		if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;

		this.zoomAnimation = null;
		this.clearInitialFraming();

		if (mode === 'log' && min > 0) {
			const logMin = Math.log(min);
			const logMax = Math.log(max);
			const logSpan = logMax - logMin;
			let deltaLog = (deltaY / this._layout.plotHeight) * logSpan;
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

			this._priceScale = {
				...this._priceScale,
				autoFit: false,
				min: nextMin,
				max: nextMax
			};
		} else {
			const span = max - min;
			const deltaPrice = (deltaY / this._layout.plotHeight) * span;
			const nextMin = min + deltaPrice;
			const nextMax = max + deltaPrice;
			if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMax <= nextMin) return;

			this._priceScale = {
				...this._priceScale,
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

		const nextRightIndex = this.clampRightIndex(this._viewport.rightIndex + deltaSlots);
		if (nextRightIndex === this._viewport.rightIndex) return;

		this._viewport = {
			...this._viewport,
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
		if (!Number.isFinite(factor) || factor <= 0 || this._layout.plotWidth <= 0) return;

		const clampedAnchorX = clamp(anchorX, 0, this._layout.plotWidth);
		const baseStep = this.zoomAnimation?.targetCandleStep ?? this._viewport.candleStep;
		const targetCandleStep = clamp(baseStep * factor, MIN_CANDLE_STEP_PX, MAX_CANDLE_STEP_PX);

		if (Math.abs(targetCandleStep - this._viewport.candleStep) < 1e-4) {
			this.zoomAnimation = null;
			return;
		}

		this.zoomAnimation = { targetCandleStep, anchorX: clampedAnchorX };
		this.markDirty();
	}

	zoomTimeScaleByDrag(deltaX: number): void {
		if (!Number.isFinite(deltaX) || deltaX === 0 || this._layout.plotWidth <= 0) return;
		const factor = Math.exp(clamp(deltaX, -400, 400) * 0.006);
		this.zoomAt(factor, this._layout.plotWidth);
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
		const { min, max, mode } = this._priceScale;

		if (mode === 'log' && min > 0 && max > min) {
			const logMin = Math.log(min);
			const logMax = Math.log(max);
			const logMid = (logMin + logMax) / 2;
			const halfSpan = Math.max(((logMax - logMin) / 2) * safeFactor, 1e-4);
			this._priceScale = {
				...this._priceScale,
				autoFit: false,
				min: Math.exp(logMid - halfSpan),
				max: Math.exp(logMid + halfSpan)
			};
		} else {
			const mid = (min + max) / 2;
			const minHalfSpan = Math.max(Math.abs(mid) * 1e-9, 1e-15);
			const halfSpan = Math.max(((max - min) / 2) * safeFactor, minHalfSpan);
			this._priceScale = {
				...this._priceScale,
				autoFit: false,
				min: mid - halfSpan,
				max: mid + halfSpan
			};
		}

		this.markDirty();
	}

	setAutoFit(autoFit: boolean): void {
		if (this._priceScale.autoFit === autoFit) return;
		this._priceScale = {
			...this._priceScale,
			autoFit
		};
		if (autoFit) {
			this.clearInitialFraming();
			this.updateAutoPriceScale();
		}
		this.markDirty();
	}

	toggleAutoFit(): boolean {
		const next = !this._priceScale.autoFit;
		this.setAutoFit(next);
		return next;
	}

	resetPriceScale(): void {
		this.clearInitialFraming();
		this._priceScale = {
			...this._priceScale,
			autoFit: true
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	setPriceScaleMode(mode: PriceScaleMode): void {
		if (this._preferredPriceScaleMode === mode && this._priceScale.preferredMode === mode) return;
		this._preferredPriceScaleMode = mode;
		if (this.pendingInitialPriceFit) {
			this._priceScale = {
				...this._priceScale,
				mode,
				preferredMode: mode
			};
			this.markDirty();
			return;
		}
		const viewportRange = getVisibleIndexRange(
			this._viewport,
			this._layout.plotWidth,
			this._candles.length
		);
		const effectiveMode: PriceScaleMode =
			mode === 'log' && !this.hasNonPositiveVisibleCandles(viewportRange) ? 'log' : 'linear';
		this._priceScale = {
			...this._priceScale,
			mode: effectiveMode,
			preferredMode: mode
		};
		if (this._priceScale.autoFit) {
			this.applyFittedPriceRange();
		} else if (
			effectiveMode === 'log' &&
			(this._priceScale.min <= 0 || this._priceScale.max <= 0)
		) {
			this.applyFittedPriceRange();
		}
		this.markDirty();
	}

	togglePriceScaleMode(): PriceScaleMode {
		const next: PriceScaleMode = this._preferredPriceScaleMode === 'linear' ? 'log' : 'linear';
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
		const currentStep = this._viewport.candleStep;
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
		if (!Number.isFinite(factor) || factor <= 0 || this._layout.plotWidth <= 0) return;

		const clampedAnchorX = clamp(anchorX, 0, this._layout.plotWidth);
		const anchorIndex = xToIndex(clampedAnchorX, this._viewport, this._layout.plotWidth);
		const nextCandleStep = clamp(
			this._viewport.candleStep * factor,
			MIN_CANDLE_STEP_PX,
			MAX_CANDLE_STEP_PX
		);

		if (nextCandleStep === this._viewport.candleStep) return;

		this.clearInitialFraming();
		const nextRightIndex =
			anchorIndex + (this._layout.plotWidth - clampedAnchorX) / nextCandleStep - 0.5;

		this._viewport = {
			rightIndex: nextRightIndex,
			candleStep: nextCandleStep
		};
		this.updateAutoPriceScale();
		this.markDirty();
	}

	indexToX(index: number): number {
		return indexToX(index, this._viewport, this._layout.plotWidth);
	}

	xToIndex(x: number): number {
		return xToIndex(x, this._viewport, this._layout.plotWidth);
	}

	priceToY(price: number): number {
		return priceToY(
			price,
			this._priceScale.min,
			this._priceScale.max,
			this._layout.plotHeight,
			this._priceScale.mode
		);
	}

	yToPrice(y: number): number {
		return yToPrice(
			y,
			this._priceScale.min,
			this._priceScale.max,
			this._layout.plotHeight,
			this._priceScale.mode
		);
	}

	getRenderState(content: RenderContent): ChartRenderState {
		const viewportRange = getVisibleIndexRange(
			this._viewport,
			this._layout.plotWidth,
			this._candles.length
		);

		const priceTicks = computePriceTicks(
			this._priceScale.min,
			this._priceScale.max,
			this._layout.plotHeight,
			48,
			this._priceScale.mode,
			this.priceDecimals,
			this.assetClass,
			this.adaptivePrecision
		);
		const adaptiveStep = this.adaptivePrecision
			? estimatePriceScaleStep(this._priceScale.min, this._priceScale.max, this._layout.plotHeight)
			: undefined;
		const timeTicks = computeTimeTicks(
			this._candles,
			this._viewport,
			this._layout.plotWidth,
			90,
			this.timezone,
			this._timeframe
		);
		const crosshair = resolveCrosshair({
			pointer: this.crosshairPointer,
			candles: this._candles,
			viewport: this._viewport,
			layout: this._layout,
			yToPrice: (y) => this.yToPrice(y),
			timezone: this.timezone,
			timeframe: this._timeframe,
			priceDecimals: this.priceDecimals,
			assetClass: this.assetClass,
			adaptivePrecision: this.adaptivePrecision,
			priceStep: adaptiveStep
		});
		const lastPrice = resolveLastPrice({
			candles: this._candles,
			timeframe: this._timeframe,
			priceScale: this._priceScale,
			layout: this._layout,
			nowMs: this.nowMs ?? Date.now(),
			priceDecimals: this.priceDecimals,
			assetClass: this.assetClass,
			showCountdown: this.showCountdown,
			adaptivePrecision: this.adaptivePrecision,
			priceStep: adaptiveStep
		});

		return {
			candles: this._candles,
			timeframe: this._timeframe,
			priceDecimals: this.priceDecimals,
			assetClass: this.assetClass,
			layout: this._layout,
			viewport: this._viewport,
			viewportRange,
			priceScale: this._priceScale,
			priceTicks,
			timeTicks,
			crosshair,
			lastPrice,
			timezone: this.timezone,
			...content
		};
	}

	private clearInitialFraming(): void {
		this.centerPriceOnLastCandle = false;
		this.pendingInitialPriceFit = false;
	}

	private hasNonPositiveVisibleCandles(viewportRange: ViewportIndexSlice): boolean {
		if (this._candles.length === 0 || viewportRange.endIndex < viewportRange.startIndex) {
			return false;
		}
		for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
			const c = this._candles[i];
			if (!c || isGapCandle(c)) continue;
			if (
				(Number.isFinite(c.low) && c.low <= 0) ||
				(Number.isFinite(c.open) && c.open <= 0) ||
				(Number.isFinite(c.close) && c.close <= 0) ||
				(Number.isFinite(c.high) && c.high <= 0)
			) {
				return true;
			}
		}
		return false;
	}

	private resolveEffectiveMode(
		viewportRange: ViewportIndexSlice,
		allowAutoRefit: boolean
	): PriceScaleMode {
		if (this._preferredPriceScaleMode !== 'log') return 'linear';
		if (this.hasNonPositiveVisibleCandles(viewportRange)) return 'linear';
		if (!allowAutoRefit && (this._priceScale.min <= 0 || this._priceScale.max <= 0)) {
			return 'linear';
		}
		return 'log';
	}

	private fitCurrentPriceRange(
		viewportRange: ViewportIndexSlice,
		mode: PriceScaleMode
	): { min: number; max: number } {
		const fitCandles = this.candlesWithVisibleBounds(viewportRange, mode);

		if (this.centerPriceOnLastCandle && this._candles.length > 0) {
			for (let i = this._candles.length - 1; i >= 0; i -= 1) {
				const candidate = this._candles[i];
				if (!isGapCandle(candidate)) {
					return fitPriceRangeCenteredOnPrice(
						fitCandles,
						viewportRange,
						candidate.close,
						0.08,
						mode
					);
				}
			}
		}
		return fitPriceRange(fitCandles, viewportRange, 0.08, mode);
	}

	private applyFittedPriceRange(): void {
		const viewportRange = getVisibleIndexRange(
			this._viewport,
			this._layout.plotWidth,
			this._candles.length
		);
		const effectiveMode = this.resolveEffectiveMode(viewportRange, true);
		const fitted = this.fitCurrentPriceRange(viewportRange, effectiveMode);
		this._priceScale = {
			...this._priceScale,
			mode: effectiveMode,
			preferredMode: this._preferredPriceScaleMode,
			min: fitted.min,
			max: fitted.max
		};
	}

	private updateAutoPriceScale(): void {
		if (this._priceScale.autoFit) {
			this.applyFittedPriceRange();
			return;
		}
		const viewportRange = getVisibleIndexRange(
			this._viewport,
			this._layout.plotWidth,
			this._candles.length
		);
		const effectiveMode = this.resolveEffectiveMode(viewportRange, false);
		if (
			effectiveMode !== this._priceScale.mode ||
			this._priceScale.preferredMode !== this._preferredPriceScaleMode
		) {
			this._priceScale = {
				...this._priceScale,
				mode: effectiveMode,
				preferredMode: this._preferredPriceScaleMode
			};
		}
	}

	private clampRightIndex(rightIndex: number): number {
		if (this._candles.length === 0) return rightIndex;
		const visibleSlots =
			this._layout.plotWidth > 0 && this._viewport.candleStep > 0
				? this._layout.plotWidth / this._viewport.candleStep
				: 20;
		const minRightIndex = 0.5;
		const maxRightIndex = this._candles.length - 1 + Math.max(20, visibleSlots - 1);
		return clamp(rightIndex, minRightIndex, maxRightIndex);
	}
}
