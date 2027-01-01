import {
	isGapCandle,
	TIMEFRAME_SECONDS,
	type AssetClass,
	type Candle,
	type Timeframe
} from '#lib/types/market.ts';
import { snapPixel } from './canvas';
import { formatPrice, priceToY } from './priceScale';
import type { ChartLayout, ChartTheme, LastPriceState, PriceScaleState } from './types';

function pad2(value: number): string {
	return String(value).padStart(2, '0');
}

export function getCandleCloseTimeSeconds(timeframe: Timeframe, candleOpenTimeSec: number): number {
	if (timeframe === '1M') {
		const date = new Date(candleOpenTimeSec * 1000);
		return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000);
	}
	return candleOpenTimeSec + TIMEFRAME_SECONDS[timeframe];
}

export function formatCandleCountdown(
	timeframe: Timeframe,
	nowMs: number,
	candleOpenTimeSec: number
): string {
	const closeTimeMs = getCandleCloseTimeSeconds(timeframe, candleOpenTimeSec) * 1000;
	const remainingSec = Math.max(0, Math.floor((closeTimeMs - nowMs) / 1000));

	if (remainingSec >= 86400) {
		const days = Math.floor(remainingSec / 86400);
		const hours = Math.floor((remainingSec % 86400) / 3600);
		const minutes = Math.floor((remainingSec % 3600) / 60);
		return `${days}d ${pad2(hours)}:${pad2(minutes)}`;
	}

	if (remainingSec >= 3600) {
		const hours = Math.floor(remainingSec / 3600);
		const minutes = Math.floor((remainingSec % 3600) / 60);
		const seconds = remainingSec % 60;
		return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
	}

	const minutes = Math.floor(remainingSec / 60);
	const seconds = remainingSec % 60;
	return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function resolveLastPrice(params: {
	candles: readonly Candle[];
	timeframe: Timeframe;
	priceScale: PriceScaleState;
	layout: ChartLayout;
	nowMs: number;
	priceDecimals?: number;
	assetClass?: AssetClass;
	showCountdown?: boolean;
	adaptivePrecision?: boolean;
	priceStep?: number;
}): LastPriceState | null {
	const {
		candles,
		timeframe,
		priceScale,
		layout,
		nowMs,
		priceDecimals,
		assetClass,
		showCountdown = true,
		adaptivePrecision = false,
		priceStep
	} = params;
	if (candles.length === 0 || layout.plotWidth <= 0 || layout.plotHeight <= 0) {
		return null;
	}

	let lastIndex = -1;
	for (let i = candles.length - 1; i >= 0; i -= 1) {
		if (!isGapCandle(candles[i])) {
			lastIndex = i;
			break;
		}
	}
	if (lastIndex < 0) return null;

	const last = candles[lastIndex];
	const isLatest = lastIndex === candles.length - 1;
	const y = priceToY(
		last.close,
		priceScale.min,
		priceScale.max,
		layout.plotHeight,
		priceScale.mode
	);
	const isBullish = last.close >= last.open;

	return {
		price: last.close,
		y,
		isBullish,
		priceLabel: formatPrice(
			last.close,
			priceDecimals,
			assetClass,
			adaptivePrecision ? { adaptive: true, step: priceStep } : undefined
		),
		countdownLabel:
			showCountdown && isLatest ? formatCandleCountdown(timeframe, nowMs, last.openTime) : null,
		isVisible: y >= 0 && y <= layout.plotHeight
	};
}

export function drawLastPriceLine(
	ctx: CanvasRenderingContext2D,
	lastPrice: LastPriceState | null,
	layout: ChartLayout,
	theme: ChartTheme
): void {
	if (!lastPrice || !lastPrice.isVisible) return;

	ctx.save();
	ctx.strokeStyle = lastPrice.isBullish ? theme.bullish : theme.bearish;
	ctx.lineWidth = 1;
	ctx.setLineDash([4, 3]);

	const y = snapPixel(lastPrice.y);
	ctx.beginPath();
	ctx.moveTo(0, y);
	ctx.lineTo(layout.plotWidth, y);
	ctx.stroke();

	ctx.restore();
}

export function drawLastPriceBadge(
	ctx: CanvasRenderingContext2D,
	lastPrice: LastPriceState | null,
	layout: ChartLayout,
	theme: ChartTheme
): void {
	if (!lastPrice) return;

	const hasCountdown = Boolean(lastPrice.countdownLabel);
	const badgeHeight = hasCountdown ? 32 : 20;
	const badgeWidth = Math.max(0, layout.priceScaleWidth - 1);
	if (badgeWidth <= 0 || layout.plotHeight <= 0) return;

	const badgeX = layout.plotWidth + 1;
	const badgeY = Math.max(
		0,
		Math.min(layout.plotHeight - badgeHeight, Math.round(lastPrice.y - badgeHeight / 2))
	);
	const bgColor = lastPrice.isBullish ? theme.bullish : theme.bearish;
	const priceTextColor = lastPrice.isBullish
		? (theme.lastPriceBullishText ?? '#ffffff')
		: (theme.lastPriceBearishText ?? '#ffffff');
	const countdownTextColor = lastPrice.isBullish
		? (theme.lastPriceBullishCountdownText ?? 'rgba(255, 255, 255, 0.9)')
		: (theme.lastPriceBearishCountdownText ?? 'rgba(255, 255, 255, 0.9)');

	ctx.save();
	ctx.fillStyle = bgColor;
	ctx.fillRect(badgeX, badgeY, badgeWidth, badgeHeight);

	ctx.fillStyle = priceTextColor;
	ctx.font = `600 ${theme.fontSize}px ${theme.fontFamily}`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';

	if (hasCountdown && lastPrice.countdownLabel) {
		ctx.fillText(lastPrice.priceLabel, layout.plotWidth + 6, badgeY + 10);

		ctx.fillStyle = countdownTextColor;
		ctx.font = `${Math.max(9, theme.fontSize - 1)}px ${theme.fontFamily}`;
		ctx.fillText(lastPrice.countdownLabel, layout.plotWidth + 6, badgeY + 23);
	} else {
		ctx.fillText(lastPrice.priceLabel, layout.plotWidth + 6, badgeY + badgeHeight / 2);
	}

	ctx.restore();
}
