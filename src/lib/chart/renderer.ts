import { snapPixel } from './canvas';
import { drawCrosshairAxisPills, drawCrosshairLines } from './crosshair';
import { drawRectangles, drawSelectedDrawingOverlay } from './drawings';
import { drawLastPriceBadge, drawLastPriceLine } from './lastPrice';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import { DEFAULT_CHART_THEME, type ChartRenderState, type ChartTheme } from './types';
import { drawVolumeOverlay } from './volume';

export function renderChart(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme = DEFAULT_CHART_THEME
): void {
	const {
		candles,
		layout,
		viewport,
		viewportRange,
		priceScale,
		priceTicks,
		timeTicks,
		crosshair,
		lastPrice
	} = state;
	const { width, height, plotWidth, plotHeight } = layout;

	if (width <= 0 || height <= 0) return;

	// 1. Background
	ctx.fillStyle = theme.background;
	ctx.fillRect(0, 0, width, height);

	// 2. Plot area (clipped)
	ctx.save();
	ctx.beginPath();
	ctx.rect(0, 0, plotWidth, plotHeight);
	ctx.clip();

	// 2a. Grid lines
	ctx.strokeStyle = theme.gridLine;
	ctx.lineWidth = 1;
	ctx.beginPath();
	for (const tick of priceTicks) {
		const y = snapPixel(tick.y);
		ctx.moveTo(0, y);
		ctx.lineTo(plotWidth, y);
	}
	for (const tick of timeTicks) {
		const x = snapPixel(tick.x);
		ctx.moveTo(x, 0);
		ctx.lineTo(x, plotHeight);
	}
	ctx.stroke();

	// 2b. Semi-transparent volume histogram in the bottom ~18% of the plot area
	drawVolumeOverlay(ctx, candles, viewportRange, viewport, layout, theme);

	// 2b-2. Drawings (Rectangles + active draft preview) rendered behind Candles
	drawRectangles(ctx, state);

	// 2c. Viewport-culled Candles
	if (candles.length > 0 && viewportRange.endIndex >= viewportRange.startIndex) {
		const bodyWidth = Math.max(1, Math.floor(viewport.candleStep * 0.7));
		const halfBody = bodyWidth / 2;

		for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
			const candle = candles[i];
			if (!candle) continue;

			const centerX = indexToX(i, viewport, plotWidth);
			const openY = priceToY(
				candle.open,
				priceScale.min,
				priceScale.max,
				plotHeight,
				priceScale.mode
			);
			const closeY = priceToY(
				candle.close,
				priceScale.min,
				priceScale.max,
				plotHeight,
				priceScale.mode
			);
			const highY = priceToY(
				candle.high,
				priceScale.min,
				priceScale.max,
				plotHeight,
				priceScale.mode
			);
			const lowY = priceToY(
				candle.low,
				priceScale.min,
				priceScale.max,
				plotHeight,
				priceScale.mode
			);

			const isBullish = candle.close >= candle.open;
			const color = isBullish ? theme.bullish : theme.bearish;

			// Wick
			const wickX = snapPixel(centerX);
			ctx.strokeStyle = color;
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(wickX, Math.round(highY));
			ctx.lineTo(wickX, Math.round(lowY));
			ctx.stroke();

			// Body
			const bodyTop = Math.min(openY, closeY);
			const bodyHeight = Math.max(1, Math.abs(closeY - openY));
			ctx.fillStyle = color;
			ctx.fillRect(
				Math.round(centerX - halfBody),
				Math.round(bodyTop),
				bodyWidth,
				Math.round(bodyHeight)
			);
		}
	}

	// 2d. Horizontal dashed last-price line across the plot area
	drawLastPriceLine(ctx, lastPrice, layout, theme);

	// 2d-2. Selection highlight and 8 resize handles rendered on top of Candles
	drawSelectedDrawingOverlay(ctx, state);

	// 2e. Dashed crosshair inside plot area
	drawCrosshairLines(ctx, crosshair, layout, theme);

	ctx.restore();

	// 3. Axis borders
	ctx.strokeStyle = theme.axisBorder;
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(snapPixel(plotWidth), 0);
	ctx.lineTo(snapPixel(plotWidth), height);
	ctx.moveTo(0, snapPixel(plotHeight));
	ctx.lineTo(width, snapPixel(plotHeight));
	ctx.stroke();

	// 4. Price Scale labels (right gutter)
	ctx.fillStyle = theme.axisText;
	ctx.font = `${theme.fontSize}px ${theme.fontFamily}`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';
	for (const tick of priceTicks) {
		ctx.fillText(tick.label, plotWidth + 8, tick.y);
	}

	// 5. Time Scale labels (bottom gutter)
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	const timeLabelY = plotHeight + layout.timeScaleHeight / 2;
	for (const tick of timeTicks) {
		ctx.fillText(tick.label, tick.x, timeLabelY);
	}

	// 6. Colored last-price badge & live countdown on Price Scale
	drawLastPriceBadge(ctx, lastPrice, layout, theme);

	// 7. Crosshair axis pills (Price Scale & Time Scale)
	drawCrosshairAxisPills(ctx, crosshair, layout, theme);
}
