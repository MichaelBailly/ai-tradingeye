import { describe, expect, it } from 'vitest';
import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
import type { Candle } from '#lib/types/market.ts';
import { ChartController } from '#lib/chart/controller.ts';

function candles(prices: number[]): Candle[] {
	return prices.map((close, i) => ({
		openTime: 1704067200 + i * 86400,
		open: close,
		close,
		high: close,
		low: close,
		volume: 1,
		isClosed: i < prices.length - 1
	}));
}

describe('Viewport transitions through the Chart Controller', () => {
	it('fits Bollinger Bands before publishing the settings transition, with pure snapshot reads', () => {
		const chart = new ChartController();
		chart.resize(900, 500);
		chart.setCandles(candles([1, 5]));
		chart.setNowMs(1704153600000);
		let publishedTop = 0;
		let notifications = 0;
		chart.subscribe(() => {
			publishedTop = chart.yToPrice(0);
			notifications++;
		});
		chart.applyIndicatorSettings({
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 2, multiplier: 10 }
		});
		// The known two-Candle bands are -17 / 3 / 23, centered on the last close.
		expect(publishedTop).toBeGreaterThan(23);
		const topBeforeRead = chart.yToPrice(0);
		chart.consumeDirty();
		const state = chart.getRenderState();
		expect(chart.getRenderState()).toEqual(state);
		expect(chart.yToPrice(0)).toBe(topBeforeRead);
		expect(notifications).toBe(1);
		expect(chart.consumeDirty()).toBe(false);
	});
});
