import { TIMEFRAME_SECONDS, type Candle, type Timeframe } from '#lib/types/market.ts';
import { formatTimeScaleTick, type TimezoneMode } from './timezone';
import type { TimeTick, Viewport, ViewportIndexSlice } from './types';

export function indexToX(index: number, viewport: Viewport, plotWidth: number): number {
	return plotWidth - (viewport.rightIndex - index + 0.5) * viewport.candleStep;
}

export function xToIndex(x: number, viewport: Viewport, plotWidth: number): number {
	return viewport.rightIndex - (plotWidth - x) / viewport.candleStep + 0.5;
}

export function addTimeframeSteps(
	openTimeSeconds: number,
	steps: number,
	timeframe: Timeframe
): number {
	if (steps === 0) return openTimeSeconds;
	if (timeframe === '1M') {
		const date = new Date(openTimeSeconds * 1000);
		return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + steps, 1) / 1000);
	}
	return openTimeSeconds + steps * TIMEFRAME_SECONDS[timeframe];
}

function monthDiff(fromSeconds: number, toSeconds: number): number {
	const from = new Date(fromSeconds * 1000);
	const to = new Date(toSeconds * 1000);
	return (
		(to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
	);
}

/**
 * Converts a Candle slot index (including negative past slots and positive future slots
 * past the Forming Candle) to a UTC Unix timestamp in seconds.
 */
export function indexToTimestamp(
	slotIndex: number,
	candles: readonly Candle[],
	timeframe: Timeframe
): number | null {
	if (candles.length === 0 || !Number.isFinite(slotIndex)) return null;
	const slot = Math.round(slotIndex);
	const lastIdx = candles.length - 1;

	if (slot >= 0 && slot <= lastIdx) {
		return candles[slot].openTime;
	}
	if (slot > lastIdx) {
		return addTimeframeSteps(candles[lastIdx].openTime, slot - lastIdx, timeframe);
	}
	return addTimeframeSteps(candles[0].openTime, slot, timeframe);
}

/**
 * Maps a UTC Unix timestamp in seconds to a Candle slot index on the active Time Scale:
 * - Within loaded history: enclosing Candle slot via binary search
 * - Beyond the Forming Candle: projected linearly forward using active Timeframe duration
 * - Before the oldest loaded Candle: projected linearly backward
 */
export function timestampToIndex(
	timestamp: number,
	candles: readonly Candle[],
	timeframe: Timeframe
): number | null {
	if (candles.length === 0 || !Number.isFinite(timestamp)) return null;

	const firstOpen = candles[0].openTime;
	const lastIdx = candles.length - 1;
	const lastOpen = candles[lastIdx].openTime;

	if (timestamp < firstOpen) {
		if (timeframe === '1M') {
			return monthDiff(firstOpen, timestamp);
		}
		return (timestamp - firstOpen) / TIMEFRAME_SECONDS[timeframe];
	}

	if (timestamp >= lastOpen) {
		const formingClose = addTimeframeSteps(lastOpen, 1, timeframe);
		if (timestamp < formingClose) {
			return lastIdx;
		}
		if (timeframe === '1M') {
			return lastIdx + monthDiff(lastOpen, timestamp);
		}
		return lastIdx + (timestamp - lastOpen) / TIMEFRAME_SECONDS[timeframe];
	}

	// Binary search for enclosing candle: candles[i].openTime <= timestamp < candles[i + 1].openTime
	let lo = 0;
	let hi = lastIdx;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const midOpen = candles[mid].openTime;
		if (midOpen === timestamp) return mid;
		if (midOpen < timestamp) {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return Math.max(0, hi);
}

export function getVisibleIndexRange(
	viewport: Viewport,
	plotWidth: number,
	candleCount: number
): ViewportIndexSlice {
	if (candleCount <= 0 || plotWidth <= 0 || viewport.candleStep <= 0) {
		return { startIndex: 0, endIndex: -1 };
	}

	const leftFloat = xToIndex(0, viewport, plotWidth);
	const rightFloat = xToIndex(plotWidth, viewport, plotWidth);

	const startIndex = Math.max(0, Math.floor(leftFloat));
	const endIndex = Math.min(candleCount - 1, Math.ceil(rightFloat));

	return { startIndex, endIndex };
}

export function getVisibleSlotRange(viewport: Viewport, plotWidth: number): ViewportIndexSlice {
	if (plotWidth <= 0 || viewport.candleStep <= 0) {
		return { startIndex: 0, endIndex: -1 };
	}

	const leftFloat = xToIndex(0, viewport, plotWidth);
	const rightFloat = xToIndex(plotWidth, viewport, plotWidth);

	return {
		startIndex: Math.floor(leftFloat),
		endIndex: Math.ceil(rightFloat)
	};
}

export function computeTimeTicks(
	candles: readonly Candle[],
	viewport: Viewport,
	plotWidth: number,
	minTickSpacingPx = 90,
	timezone: TimezoneMode = 'local',
	timeframe: Timeframe = '1D'
): TimeTick[] {
	if (candles.length === 0 || plotWidth <= 0 || viewport.candleStep <= 0) {
		return [];
	}

	const slotRange = getVisibleSlotRange(viewport, plotWidth);
	if (slotRange.endIndex < slotRange.startIndex) {
		return [];
	}

	const stepSlots = Math.max(1, Math.ceil(minTickSpacingPx / Math.max(viewport.candleStep, 1)));
	const firstAligned = Math.ceil(slotRange.startIndex / stepSlots) * stepSlots;
	const ticks: TimeTick[] = [];
	let prevOpenTime: number | undefined;

	for (let i = firstAligned; i <= slotRange.endIndex; i += stepSlots) {
		const slot = i === 0 ? 0 : i;
		const openTime = indexToTimestamp(slot, candles, timeframe);
		if (openTime === null) continue;
		const x = indexToX(slot, viewport, plotWidth);
		if (x < 24 || x > plotWidth - 24) continue;
		ticks.push({
			index: slot,
			x,
			openTime,
			label: formatTimeScaleTick(openTime, timezone, timeframe, prevOpenTime)
		});
		prevOpenTime = openTime;
	}

	return ticks;
}
