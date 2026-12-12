import type { AssetClass, Candle, Timeframe } from '#lib/types/market.ts';
import { snapPixel } from './canvas';
import { formatPrice } from './priceScale';
import { indexToX, xToIndex } from './timeScale';
import { formatCrosshairTime, type TimezoneMode } from './timezone';
import type {
	ChartLayout,
	ChartTheme,
	CrosshairState,
	Viewport,
	ViewportIndexSlice
} from './types';

export interface CrosshairPointer {
	x: number;
	y: number;
}

export function resolveCrosshair(params: {
	pointer: CrosshairPointer | null;
	candles: readonly Candle[];
	viewportRange: ViewportIndexSlice;
	viewport: Viewport;
	layout: ChartLayout;
	yToPrice: (y: number) => number;
	timezone: TimezoneMode;
	timeframe?: Timeframe;
	priceDecimals?: number;
	assetClass?: AssetClass;
}): CrosshairState | null {
	const {
		pointer,
		candles,
		viewportRange,
		viewport,
		layout,
		yToPrice,
		timezone,
		timeframe,
		priceDecimals,
		assetClass
	} = params;

	if (!pointer || candles.length === 0 || layout.plotWidth <= 0 || layout.plotHeight <= 0) {
		return null;
	}

	if (
		pointer.x < 0 ||
		pointer.x > layout.plotWidth ||
		pointer.y < 0 ||
		pointer.y > layout.plotHeight + (layout.rsiHeight ?? 0)
	) {
		return null;
	}

	if (viewportRange.endIndex < viewportRange.startIndex) {
		return null;
	}

	const rawIndex = xToIndex(pointer.x, viewport, layout.plotWidth);
	const snappedIndex = Math.max(
		viewportRange.startIndex,
		Math.min(viewportRange.endIndex, Math.round(rawIndex))
	);
	const candle = candles[snappedIndex];
	if (!candle) return null;

	const x = indexToX(snappedIndex, viewport, layout.plotWidth);
	const y = pointer.y;
	const price = yToPrice(y);

	return {
		candleIndex: snappedIndex,
		candle,
		x,
		y,
		price,
		priceLabel: formatPrice(price, priceDecimals, assetClass),
		timeLabel: formatCrosshairTime(candle.openTime, timezone, timeframe)
	};
}

export function drawCrosshairLines(
	ctx: CanvasRenderingContext2D,
	crosshair: CrosshairState | null,
	layout: ChartLayout,
	theme: ChartTheme
): void {
	if (!crosshair) return;

	ctx.save();
	ctx.beginPath();
	ctx.rect(0, 0, layout.plotWidth, layout.plotHeight + (layout.rsiHeight ?? 0));
	ctx.clip();
	ctx.strokeStyle = theme.crosshairLine;
	ctx.lineWidth = 1;
	ctx.setLineDash([4, 4]);

	const x = snapPixel(crosshair.x);
	const y = snapPixel(crosshair.y);

	ctx.beginPath();
	ctx.moveTo(x, 0);
	ctx.lineTo(x, layout.plotHeight + (layout.rsiHeight ?? 0));
	if (crosshair.y < layout.plotHeight) {
		ctx.moveTo(0, y);
		ctx.lineTo(layout.plotWidth, y);
	}
	ctx.stroke();

	ctx.restore();
}

export function drawCrosshairAxisPills(
	ctx: CanvasRenderingContext2D,
	crosshair: CrosshairState | null,
	layout: ChartLayout,
	theme: ChartTheme
): void {
	if (!crosshair) return;

	ctx.save();
	ctx.font = `${theme.fontSize}px ${theme.fontFamily}`;

	// Price Scale pill is only meaningful for a pointer in price.
	if (crosshair.y < layout.plotHeight) {
		const pricePillHeight = 20;
		const pricePillY = Math.max(
			0,
			Math.min(layout.plotHeight - pricePillHeight, Math.round(crosshair.y - pricePillHeight / 2))
		);
		ctx.fillStyle = theme.crosshairPillBg;
		ctx.fillRect(
			layout.plotWidth + 1,
			pricePillY,
			Math.max(0, layout.priceScaleWidth - 1),
			pricePillHeight
		);

		ctx.fillStyle = theme.crosshairPillText;
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		ctx.fillText(crosshair.priceLabel, layout.plotWidth + 8, pricePillY + pricePillHeight / 2);
	}

	// Time Scale pill (bottom gutter)
	const timeTextWidth = ctx.measureText(crosshair.timeLabel).width;
	const timePillWidth = Math.ceil(timeTextWidth) + 16;
	const timePillHeight = Math.max(18, layout.timeScaleHeight - 4);
	const timePillX = Math.max(
		0,
		Math.min(layout.plotWidth - timePillWidth, Math.round(crosshair.x - timePillWidth / 2))
	);
	const timePillY =
		layout.plotHeight +
		(layout.rsiHeight ?? 0) +
		Math.floor((layout.timeScaleHeight - timePillHeight) / 2);

	ctx.fillStyle = theme.crosshairPillBg;
	ctx.fillRect(timePillX, timePillY, timePillWidth, timePillHeight);

	ctx.fillStyle = theme.crosshairPillText;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(crosshair.timeLabel, timePillX + timePillWidth / 2, timePillY + timePillHeight / 2);

	ctx.restore();
}
