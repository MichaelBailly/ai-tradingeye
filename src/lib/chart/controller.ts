import type { Candle } from '#lib/types/market.ts';
import { computePriceTicks, fitPriceRange, priceToY, yToPrice } from './priceScale';
import { computeTimeTicks, getVisibleIndexRange, indexToX, xToIndex } from './timeScale';
import type { ChartLayout, ChartRenderState, PriceScaleState, Viewport } from './types';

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
	private priceDecimals: number | undefined = undefined;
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

	setPriceDecimals(decimals: number | undefined): void {
		if (this.priceDecimals === decimals) return;
		this.priceDecimals = decimals;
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
			this.layout.plotHeight,
			undefined,
			this.priceDecimals
		);
		const timeTicks = computeTimeTicks(
			this.candles,
			visibleRange,
			this.viewport,
			this.layout.plotWidth
		);

		return {
			candles: this.candles,
			layout: this.layout,
			viewport: this.viewport,
			visibleRange,
			priceScale: this.priceScale,
			priceTicks,
			timeTicks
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
