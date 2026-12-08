import type { Candle, Timeframe } from '#lib/types/market.ts';
import { resolveCrosshair, type CrosshairPointer } from './crosshair';
import { computePriceTicks, fitPriceRange, priceToY, yToPrice } from './priceScale';
import { computeTimeTicks, getVisibleIndexRange, indexToX, xToIndex } from './timeScale';
import type { TimezoneMode } from './timezone';
import type { ChartLayout, ChartRenderState, PriceScaleState, Viewport } from './types';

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
export const DEFAULT_PRICE_SCALE_WIDTH = 76;
export const DEFAULT_TIME_SCALE_HEIGHT = 28;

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
	private timezone: TimezoneMode = 'local';
	private timeframe: Timeframe = '1D';
	private crosshairPointer: CrosshairPointer | null = null;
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
		this.candles = candles;
		this.resetViewport();
	}

	setViewport(partial: Partial<Viewport>): void {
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
		this.updateAutoPriceScale();
		this.markDirty();
	}

	resetViewport(): void {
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

	indexToX(index: number): number {
		return indexToX(index, this.viewport, this.layout.plotWidth);
	}

	xToIndex(x: number): number {
		return xToIndex(x, this.viewport, this.layout.plotWidth);
	}

	priceToY(price: number): number {
		return priceToY(price, this.priceScale.min, this.priceScale.max, this.layout.plotHeight);
	}

	yToPrice(y: number): number {
		return yToPrice(y, this.priceScale.min, this.priceScale.max, this.layout.plotHeight);
	}

	getRenderState(): ChartRenderState {
		const visibleRange = getVisibleIndexRange(
			this.viewport,
			this.layout.plotWidth,
			this.candles.length
		);

		if (this.priceScale.autoFit) {
			const fitted = fitPriceRange(this.candles, visibleRange);
			this.priceScale = {
				...this.priceScale,
				min: fitted.min,
				max: fitted.max
			};
		}

		const priceTicks = computePriceTicks(
			this.priceScale.min,
			this.priceScale.max,
			this.layout.plotHeight
		);
		const timeTicks = computeTimeTicks(
			this.candles,
			visibleRange,
			this.viewport,
			this.layout.plotWidth,
			90,
			this.timezone,
			this.timeframe
		);
		const crosshair = resolveCrosshair({
			pointer: this.crosshairPointer,
			candles: this.candles,
			visibleRange,
			viewport: this.viewport,
			layout: this.layout,
			yToPrice: (y) => this.yToPrice(y),
			timezone: this.timezone,
			timeframe: this.timeframe
		});

		return {
			candles: this.candles,
			layout: this.layout,
			viewport: this.viewport,
			visibleRange,
			priceScale: this.priceScale,
			priceTicks,
			timeTicks,
			crosshair,
			timezone: this.timezone
		};
	}

	private updateAutoPriceScale(): void {
		if (!this.priceScale.autoFit) return;
		const visibleRange = getVisibleIndexRange(
			this.viewport,
			this.layout.plotWidth,
			this.candles.length
		);
		const fitted = fitPriceRange(this.candles, visibleRange);
		this.priceScale = {
			...this.priceScale,
			min: fitted.min,
			max: fitted.max
		};
	}
}
