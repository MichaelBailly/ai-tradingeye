import type { Candle, Timeframe } from '#lib/types/market.ts';
import { formatTimeScaleTick, type TimezoneMode } from './timezone';
import type { TimeTick, Viewport, VisibleRange } from './types';

export function indexToX(index: number, viewport: Viewport, plotWidth: number): number {
	return plotWidth - (viewport.rightIndex - index + 0.5) * viewport.candleStep;
}

export function xToIndex(x: number, viewport: Viewport, plotWidth: number): number {
	return viewport.rightIndex - (plotWidth - x) / viewport.candleStep + 0.5;
}

export function getVisibleIndexRange(
	viewport: Viewport,
	plotWidth: number,
	candleCount: number
): VisibleRange {
	if (candleCount <= 0 || plotWidth <= 0 || viewport.candleStep <= 0) {
		return { startIndex: 0, endIndex: -1 };
	}

	const leftFloat = xToIndex(0, viewport, plotWidth);
	const rightFloat = xToIndex(plotWidth, viewport, plotWidth);

	const startIndex = Math.max(0, Math.floor(leftFloat));
	const endIndex = Math.min(candleCount - 1, Math.ceil(rightFloat));

	return { startIndex, endIndex };
}

export function formatTimeTickLabel(
	openTimeSeconds: number,
	prevOpenTimeSeconds?: number,
	timezone: TimezoneMode = 'utc',
	timeframe?: Timeframe
): string {
	return formatTimeScaleTick(openTimeSeconds, timezone, timeframe, prevOpenTimeSeconds);
}

export function computeTimeTicks(
	candles: readonly Candle[],
	visibleRange: VisibleRange,
	viewport: Viewport,
	plotWidth: number,
	minTickSpacingPx = 90,
	timezone: TimezoneMode = 'local',
	timeframe?: Timeframe
): TimeTick[] {
	if (candles.length === 0 || visibleRange.endIndex < visibleRange.startIndex || plotWidth <= 0) {
		return [];
	}

	const stepSlots = Math.max(1, Math.ceil(minTickSpacingPx / Math.max(viewport.candleStep, 1)));
	const firstAligned = Math.ceil(visibleRange.startIndex / stepSlots) * stepSlots;
	const ticks: TimeTick[] = [];
	let prevOpenTime: number | undefined;

	for (let i = firstAligned; i <= visibleRange.endIndex; i += stepSlots) {
		const candle = candles[i];
		if (!candle) continue;
		const x = indexToX(i, viewport, plotWidth);
		if (x < 24 || x > plotWidth - 24) continue;
		ticks.push({
			index: i,
			x,
			openTime: candle.openTime,
			label: formatTimeTickLabel(candle.openTime, prevOpenTime, timezone, timeframe)
		});
		prevOpenTime = candle.openTime;
	}

	return ticks;
}
