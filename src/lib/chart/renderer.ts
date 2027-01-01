import { appearanceColor } from '#lib/indicators/appearance.ts';
import { isGapCandle } from '#lib/types/market.ts';
import { drawBollinger } from './bollingerRenderer';
import { snapPixel } from './canvas';
import { drawCrosshairAxisPills, drawCrosshairLines } from './crosshair';
import {
	drawDrawings,
	drawHorizontalLinePriceBadges,
	drawSelectedDrawingOverlay
} from './drawings';
import { drawLastPriceBadge, drawLastPriceLine } from './lastPrice';
import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import { DEFAULT_CHART_THEME, type ChartRenderState, type ChartTheme } from './types';
import { MIN_CANDLE_STEP_PX } from '#lib/chart/viewportModel.ts';
import { drawVolumeOverlay } from './volume';

const FULL_GLOW_STEP_PX = 18;

// Blur one silhouette per color behind the sharp Candles. Expanding the bodies
// lets the glow cross gaps even where a tall Candle meets a very short one.
function drawCandleGlow(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	bodyWidth: number,
	glow: number,
	colors: Pick<ChartTheme, 'bullish' | 'bearish'>,
	yFor: (price: number) => number
) {
	const { candles, viewportRange, viewport, layout } = state;
	const bullish = new Path2D();
	const bearish = new Path2D();
	const spread = 2.5 * glow;
	for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
		const candle = candles[i];
		if (!candle || isGapCandle(candle)) continue;
		const x = indexToX(i, viewport, layout.plotWidth);
		const open = yFor(candle.open);
		const close = yFor(candle.close);
		const path = candle.close >= candle.open ? bullish : bearish;
		const high = yFor(candle.high);
		path.rect(x - glow / 2, high, glow, yFor(candle.low) - high);
		path.rect(
			x - bodyWidth / 2 - spread,
			Math.min(open, close) - spread,
			bodyWidth + 2 * spread,
			Math.max(1, Math.abs(close - open)) + 2 * spread
		);
	}

	ctx.save();
	// Canvas filter radii use device pixels even when the context is scaled.
	ctx.filter = `blur(${6.5 * glow * ctx.getTransform().a}px)`;
	ctx.globalAlpha = 0.9 * Math.cbrt(glow);
	ctx.fillStyle = colors.bullish;
	ctx.fill(bullish);
	ctx.fillStyle = colors.bearish;
	ctx.fill(bearish);
	ctx.restore();
}

function renderChartBase(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme = DEFAULT_CHART_THEME,
	neon = false
): void {
	const { candles, layout, viewport, viewportRange, priceScale, priceTicks, timeTicks, lastPrice } =
		state;
	const { width, height, plotWidth, plotHeight } = layout;

	if (width <= 0 || height <= 0) return;

	// 1. Background
	if (theme.backgroundGradient) {
		const gradient = ctx.createLinearGradient(0, 0, 0, height);
		gradient.addColorStop(0, theme.backgroundGradient.top);
		gradient.addColorStop(1, theme.backgroundGradient.bottom);
		ctx.fillStyle = gradient;
	} else {
		ctx.fillStyle = theme.background;
	}
	ctx.fillRect(0, 0, width, height);

	// 2. Plot area (clipped)
	ctx.save();
	ctx.beginPath();
	ctx.rect(0, 0, plotWidth, plotHeight);
	ctx.clip();

	// 2a. Grid lines
	const horizontalGridLine =
		theme.horizontalGridLine !== undefined ? theme.horizontalGridLine : theme.gridLine;
	const verticalGridLine =
		theme.verticalGridLine !== undefined ? theme.verticalGridLine : theme.gridLine;
	ctx.lineWidth = 1;
	if (horizontalGridLine) {
		ctx.strokeStyle = horizontalGridLine;
		ctx.beginPath();
		for (const tick of priceTicks) {
			const y = snapPixel(tick.y);
			ctx.moveTo(0, y);
			ctx.lineTo(plotWidth, y);
		}
		ctx.stroke();
	}
	if (verticalGridLine) {
		ctx.strokeStyle = verticalGridLine;
		ctx.beginPath();
		for (const tick of timeTicks) {
			const x = snapPixel(tick.x);
			ctx.moveTo(x, 0);
			ctx.lineTo(x, plotHeight);
		}
		ctx.stroke();
	}

	// 2b. Semi-transparent volume histogram in the bottom ~18% of the plot area
	if (!state.hideVolume) {
		drawVolumeOverlay(ctx, candles, viewportRange, viewport, layout, theme, neon);
	}

	drawBollinger(ctx, state, neon);

	// 2b-2. Drawings and active draft preview rendered behind Candles
	drawDrawings(ctx, state);

	// 2c. Viewport-culled Candles
	if (candles.length > 0 && viewportRange.endIndex >= viewportRange.startIndex) {
		const bodyWidth = Math.max(1, Math.floor(viewport.candleStep * 0.7));
		const halfBody = bodyWidth / 2;
		const defaultCandlePart = {
			enabled: true,
			bullish: theme.bullish,
			bearish: theme.bearish
		};
		const bodyStyle = theme.candles?.body ?? defaultCandlePart;
		const borderStyle = theme.candles?.border ?? defaultCandlePart;
		const wickStyle = theme.candles?.wick ?? defaultCandlePart;
		const shouldDrawBorder = borderStyle.enabled && (!bodyStyle.enabled || bodyWidth >= 3);

		const yFor = (price: number) =>
			priceToY(price, priceScale.min, priceScale.max, plotHeight, priceScale.mode);
		const glow = neon
			? Math.min(
					1,
					(viewport.candleStep - MIN_CANDLE_STEP_PX) / (FULL_GLOW_STEP_PX - MIN_CANDLE_STEP_PX)
				)
			: 0;
		const neonLineWidth = 1 + 0.6 * glow;
		if (neon) {
			ctx.save();
			ctx.lineJoin = 'round';
			if (glow > 0) drawCandleGlow(ctx, state, bodyWidth, glow, bodyStyle, yFor);
		}

		for (let i = viewportRange.startIndex; i <= viewportRange.endIndex; i++) {
			const candle = candles[i];
			if (!candle) continue;

			const centerX = indexToX(i, viewport, plotWidth);
			if (isGapCandle(candle)) {
				const slotWidth = Math.max(2, Math.floor(viewport.candleStep * 0.8));
				ctx.save();
				ctx.fillStyle = 'rgba(120, 123, 134, 0.10)';
				ctx.fillRect(Math.round(centerX - slotWidth / 2), 0, slotWidth, plotHeight);
				ctx.strokeStyle = 'rgba(120, 123, 134, 0.35)';
				ctx.lineWidth = 1;
				ctx.setLineDash([3, 3]);
				const gapX = snapPixel(centerX);
				ctx.beginPath();
				ctx.moveTo(gapX, 0);
				ctx.lineTo(gapX, plotHeight);
				ctx.stroke();
				ctx.restore();
				continue;
			}
			const openY = yFor(candle.open);
			const closeY = yFor(candle.close);
			const highY = yFor(candle.high);
			const lowY = yFor(candle.low);

			const isBullish = candle.close >= candle.open;
			const bodyLeft = Math.round(centerX - halfBody);
			const bodyTop = Math.round(Math.min(openY, closeY));
			const bodyHeight = Math.max(1, Math.round(Math.abs(closeY - openY)));
			const bodyBottom = bodyTop + bodyHeight;
			const highPx = Math.round(highY);
			const lowPx = Math.round(lowY);

			// Split upper and lower wicks so disabling Body leaves a clean hollow interior
			if (wickStyle.enabled) {
				const wickX = snapPixel(centerX);
				ctx.strokeStyle = isBullish ? wickStyle.bullish : wickStyle.bearish;
				ctx.lineWidth = neonLineWidth;
				ctx.beginPath();
				if (highPx < bodyTop) {
					ctx.moveTo(wickX, highPx);
					ctx.lineTo(wickX, bodyTop);
				}
				if (lowPx > bodyBottom) {
					ctx.moveTo(wickX, bodyBottom);
					ctx.lineTo(wickX, lowPx);
				}
				ctx.stroke();
			}

			// Filled Body
			if (bodyStyle.enabled) {
				// Leave a dark core inside the neon tube. Narrow Candles need their full color.
				const bodyColor = isBullish ? bodyStyle.bullish : bodyStyle.bearish;
				ctx.fillStyle =
					neon && shouldDrawBorder && bodyHeight >= 3
						? isBullish
							? '#053c3d'
							: '#400f27'
						: bodyColor;
				ctx.fillRect(bodyLeft, bodyTop, bodyWidth, bodyHeight);
			}

			// Pixel-aligned inner Border (steps aside over filled Body when bodyWidth < 3px)
			if (shouldDrawBorder) {
				const borderColor = isBullish ? borderStyle.bullish : borderStyle.bearish;
				if (bodyWidth >= 2 && bodyHeight >= 2) {
					ctx.strokeStyle = borderColor;
					ctx.lineWidth = neonLineWidth;
					ctx.strokeRect(bodyLeft + 0.5, bodyTop + 0.5, bodyWidth - 1, bodyHeight - 1);
				} else {
					ctx.fillStyle = borderColor;
					ctx.fillRect(bodyLeft, bodyTop, bodyWidth, bodyHeight);
				}
			}
		}
		if (neon) ctx.restore();
	}

	// 2d. Horizontal dashed last-price line across the plot area
	drawLastPriceLine(ctx, lastPrice, layout, theme);

	// 2d-2. Selected Drawing handles rendered on top of Candles
	drawSelectedDrawingOverlay(ctx, state);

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

	drawRsiPane(ctx, state, theme, neon);

	// 4. Price Scale labels (right gutter)
	ctx.fillStyle = theme.axisText;
	ctx.font = `${theme.fontSize}px ${theme.fontFamily}`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';
	for (const tick of priceTicks) {
		ctx.fillText(tick.label, plotWidth + 8, tick.y);
	}

	// 4b. Horizontal Line Price Scale badges (above axis ticks, below last-price and crosshair pills)
	drawHorizontalLinePriceBadges(ctx, state, theme);

	// 5. Time Scale labels (bottom gutter)
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	const timeLabelY = plotHeight + (layout.rsiHeight ?? 0) + layout.timeScaleHeight / 2;
	for (const tick of timeTicks) {
		ctx.fillText(tick.label, tick.x, timeLabelY);
	}
}

function drawRsiPane(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme,
	neon: boolean
): void {
	const { rsi, layout, viewport, viewportRange } = state;
	const height = layout.rsiHeight ?? 0;
	if (!rsi || height <= 0) return;
	const top = layout.plotHeight;
	const yFor = (value: number) => top + (1 - value / 100) * height;
	ctx.save();
	ctx.strokeStyle = theme.axisBorder;
	ctx.beginPath();
	ctx.moveTo(0, snapPixel(top + height));
	ctx.lineTo(layout.width, snapPixel(top + height));
	ctx.stroke();

	// Vertical time grid lines extend through the RSI Pane; horizontal price grid lines never do.
	const verticalGridLine =
		theme.verticalGridLine !== undefined ? theme.verticalGridLine : theme.gridLine;
	if (verticalGridLine) {
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, top, layout.plotWidth, height);
		ctx.clip();
		ctx.strokeStyle = verticalGridLine;
		ctx.lineWidth = 1;
		ctx.setLineDash([]);
		ctx.beginPath();
		for (const tick of state.timeTicks) {
			const x = snapPixel(tick.x);
			ctx.moveTo(x, top);
			ctx.lineTo(x, top + height);
		}
		ctx.stroke();
		ctx.restore();
	}
	ctx.fillStyle = appearanceColor(rsi.appearance.shade);
	const { lower, upper } = rsi.thresholds;
	ctx.fillRect(0, yFor(upper), layout.plotWidth, (height * (upper - lower)) / 100);
	ctx.font = `${theme.fontSize}px ${theme.fontFamily}`;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';
	for (const [value, style] of [
		[lower, rsi.appearance.lowerGuide],
		[50, rsi.appearance.centerGuide],
		[upper, rsi.appearance.upperGuide]
	] as const) {
		const y = snapPixel(yFor(value));
		ctx.strokeStyle = appearanceColor(style);
		ctx.lineWidth = 1;
		ctx.setLineDash([4, 4]);
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(layout.plotWidth, y);
		ctx.stroke();
		ctx.fillStyle = theme.axisText;
		ctx.fillText(String(value), layout.plotWidth + 8, y);
	}
	ctx.setLineDash([]);
	ctx.beginPath();
	ctx.rect(0, top, layout.plotWidth, height);
	ctx.clip();
	ctx.lineWidth = 1.5;
	if (neon) {
		ctx.save();
		ctx.lineJoin = 'round';
		ctx.lineJoin = 'round';
	}
	function strokeTrace() {
		if (neon) {
			ctx.save();
			ctx.globalAlpha = 0.16;
			ctx.lineWidth = 5;
			ctx.stroke();
			ctx.restore();
		}
		ctx.stroke();
	}
	let activeStyle: 'line' | 'belowThreshold' | 'aboveThreshold' | null = null;
	const traceY = (value: number) => Math.max(top + 1, Math.min(top + height - 1, yFor(value)));
	// Include adjacent points for continuous strokes at the Viewport boundaries.
	for (
		let i = Math.max(1, viewportRange.startIndex - 1);
		i <= Math.min(rsi.values.length - 1, viewportRange.endIndex + 1);
		i++
	) {
		const from = rsi.values[i - 1];
		const to = rsi.values[i];
		if (from === null || to === null) {
			if (activeStyle) strokeTrace();
			activeStyle = null;
			continue;
		}
		// Split in value space so even a single stroke crossing both boundaries
		// retains its neutral portion and reaches the exact threshold intersections.
		const stops = [0, 1];
		for (const threshold of [lower, upper]) {
			const fraction = (threshold - from) / (to - from);
			if (fraction > 0 && fraction < 1) stops.push(fraction);
		}
		stops.sort((a, b) => a - b);
		for (let part = 1; part < stops.length; part++) {
			const start = stops[part - 1];
			const end = stops[part];
			const middleValue = from + ((to - from) * (start + end)) / 2;
			const style =
				middleValue < lower ? 'belowThreshold' : middleValue > upper ? 'aboveThreshold' : 'line';
			if (style !== activeStyle) {
				if (activeStyle) strokeTrace();
				ctx.strokeStyle = appearanceColor(rsi.appearance[style]);

				ctx.beginPath();
				ctx.moveTo(
					indexToX(i - 1 + start, viewport, layout.plotWidth),
					traceY(from + (to - from) * start)
				);
				activeStyle = style;
			}
			ctx.lineTo(
				indexToX(i - 1 + end, viewport, layout.plotWidth),
				traceY(from + (to - from) * end)
			);
		}
	}
	if (activeStyle) strokeTrace();
	if (neon) {
		const latest = rsi.values.at(-1);
		if (latest != null && viewportRange.endIndex >= rsi.values.length - 1) {
			ctx.beginPath();
			ctx.arc(
				indexToX(rsi.values.length - 1, viewport, layout.plotWidth),
				traceY(latest),
				3,
				0,
				Math.PI * 2
			);
			ctx.fillStyle = '#ffffff';
			ctx.fill();
			ctx.stroke();
		}
		ctx.restore();
	}
	if (rsi.divergenceEnabled) {
		ctx.strokeStyle = ctx.fillStyle = appearanceColor(rsi.appearance.divergence);
		ctx.lineWidth = 2;
		ctx.setLineDash([]);
		ctx.textAlign = 'center';
		for (const pattern of rsi.divergences) {
			const x1 = indexToX(pattern.from.index, viewport, layout.plotWidth);
			const x2 = indexToX(pattern.to.index, viewport, layout.plotWidth);
			if (x2 < 0 || x1 > layout.plotWidth) continue;
			const y1 = yFor(pattern.from.value);
			const y2 = yFor(pattern.to.value);
			ctx.beginPath();
			ctx.moveTo(x1, y1);
			ctx.lineTo(x2, y2);
			ctx.stroke();
			const halfLabel = ctx.measureText(pattern.label).width / 2 + 4;
			const labelX = Math.max(halfLabel, Math.min(layout.plotWidth - halfLabel, (x1 + x2) / 2));
			const labelY = Math.max(top + 10, Math.min(top + height - 10, (y1 + y2) / 2 - 12));
			const textX =
				neon && labelY < top + 36 && layout.plotWidth > 320
					? Math.max(144 + halfLabel, labelX)
					: labelX;
			ctx.fillText(pattern.label, textX, labelY);
		}
	}
	if (rsi.failureSwingsEnabled) {
		ctx.strokeStyle = ctx.fillStyle = appearanceColor(rsi.appearance.failureSwing);
		ctx.lineWidth = 2;
		ctx.setLineDash([6, 4]);
		ctx.textAlign = 'center';
		for (const pattern of rsi.failureSwings) {
			const anchors = [pattern.from, pattern.rebound, pattern.pullback, pattern.breakout];
			const x1 = indexToX(pattern.from.index, viewport, layout.plotWidth);
			const x2 = indexToX(pattern.breakout.index, viewport, layout.plotWidth);
			if (x2 < 0 || x1 > layout.plotWidth) continue;
			ctx.beginPath();
			anchors.forEach((anchor, i) => {
				const x = indexToX(anchor.index, viewport, layout.plotWidth);
				const y = yFor(anchor.value);
				if (i === 0) ctx.moveTo(x, y);
				else ctx.lineTo(x, y);
			});
			ctx.stroke();
			const halfLabel = ctx.measureText(pattern.label).width / 2 + 4;
			const labelX = Math.max(halfLabel, Math.min(layout.plotWidth - halfLabel, x2));
			const labelY = Math.max(
				top + 10,
				Math.min(
					top + height - 10,
					yFor(pattern.breakout.value) + (pattern.direction === 'bullish' ? -12 : 16)
				)
			);
			const textY =
				neon && height >= 100 ? top + (pattern.direction === 'bullish' ? height - 12 : 12) : labelY;
			ctx.fillText(pattern.label, labelX, textY);
		}
	}

	ctx.restore();
}

function renderChartOverlays(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme
): void {
	// Dynamic overlays do not require re-rasterizing the neon plot.
	drawCrosshairLines(ctx, state.crosshair, state.layout, theme);
	// Colored last-price badge & live countdown on Price Scale
	drawLastPriceBadge(ctx, state.lastPrice, state.layout, theme);

	// 7. Crosshair axis pills (Price Scale & Time Scale)
	drawCrosshairAxisPills(ctx, state.crosshair, state.layout, theme);
	if (state.magnetTarget) {
		ctx.save();
		ctx.fillStyle = '#2962ff';
		ctx.beginPath();
		ctx.arc(state.magnetTarget.x, state.magnetTarget.y, 4, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}
}

export function renderChart(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	theme: ChartTheme = DEFAULT_CHART_THEME,
	neon = false
): void {
	renderChartBase(ctx, state, theme, neon);
	renderChartOverlays(ctx, state, theme);
}

/** One bounded raster cache per mounted chart; the normal renderer stays unchanged. */
export function createChartRenderer() {
	let raster: OffscreenCanvas | null = null;
	let key: readonly unknown[] = [];
	function dispose() {
		if (raster) {
			raster.width = 0;
			raster.height = 0;
		}
		raster = null;
		key = [];
	}
	return {
		dispose,
		render(
			ctx: CanvasRenderingContext2D,
			state: ChartRenderState,
			theme: ChartTheme,
			neon: boolean
		) {
			if (!neon || typeof OffscreenCanvas === 'undefined') {
				dispose();
				renderChart(ctx, state, theme, neon);
				return;
			}
			const transform = ctx.getTransform();
			// Geometry is mutable inside the controller, so capture its scalar values.
			// Arrays from the data/study engines are replaced on data/calculation updates.
			const nextKey = [
				theme,
				ctx.canvas.width,
				ctx.canvas.height,
				transform.a,
				transform.d,
				state.candles,
				state.candles.length,
				state.candles.at(-1),
				JSON.stringify([
					state.layout,
					state.viewport,
					state.priceScale,
					state.drawings,
					state.draftDrawing
				]),
				state.timeframe,
				state.timezone,
				state.priceDecimals,
				state.assetClass,
				state.selectedDrawingId,
				state.lockAllDrawings,
				state.lastPrice?.price,
				state.lastPrice?.isBullish,
				state.bollinger?.values,
				state.rsi?.values,
				state.rsi?.appearance,
				state.rsi?.thresholds.lower,
				state.rsi?.thresholds.upper,
				state.rsi?.divergences,
				state.rsi?.failureSwings,
				state.rsi?.divergenceEnabled,
				state.rsi?.failureSwingsEnabled
			];
			if (!raster || nextKey.some((value, i) => value !== key[i])) {
				raster ??= new OffscreenCanvas(ctx.canvas.width, ctx.canvas.height);
				if (raster.width !== ctx.canvas.width) raster.width = ctx.canvas.width;
				if (raster.height !== ctx.canvas.height) raster.height = ctx.canvas.height;
				const base = raster.getContext('2d');
				if (!base) {
					renderChart(ctx, state, theme, neon);
					return;
				}
				base.setTransform(transform);
				renderChartBase(base as unknown as CanvasRenderingContext2D, state, theme, neon);
				key = nextKey;
			}
			ctx.save();
			ctx.resetTransform();
			ctx.drawImage(raster, 0, 0);
			ctx.restore();
			renderChartOverlays(ctx, state, theme);
		}
	};
}
