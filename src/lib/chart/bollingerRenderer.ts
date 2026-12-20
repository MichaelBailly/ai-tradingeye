import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import type { ChartRenderState } from './types';

/** Called inside the price pane clip, before Drawings and Candles. */
export function drawBollinger(
	ctx: CanvasRenderingContext2D,
	state: ChartRenderState,
	neon = false
): void {
	const { bollinger, viewportRange, viewport, layout, priceScale } = state;
	if (!bollinger) return;
	const start = Math.max(0, viewportRange.startIndex - 1);
	const end = Math.min(bollinger.values.length - 1, viewportRange.endIndex + 1);
	const x = (index: number) => indexToX(index, viewport, layout.plotWidth);
	const y = (price: number) =>
		priceToY(price, priceScale.min, priceScale.max, layout.plotHeight, priceScale.mode);
	const visible = (price: number) =>
		Number.isFinite(price) && (priceScale.mode !== 'log' || price > 0);
	if (neon) ctx.save();

	if (neon) {
		// Eight low-opacity steps approximate the edge-to-center gradient with only
		// sixteen solid fills, avoiding hundreds of separate gradient raster jobs.
		for (const edge of ['upper', 'lower'] as const) {
			for (let strip = 0; strip < 8; strip++) {
				ctx.fillStyle =
					edge === 'upper'
						? `rgba(174,96,255,${0.02 + strip * 0.022})`
						: `rgba(39,140,255,${0.02 + strip * 0.022})`;
				ctx.beginPath();
				for (let i = start + 1; i <= end; i++) {
					const a = bollinger.values[i - 1];
					const b = bollinger.values[i];
					if (!a || !b || !visible(a.lower) || !visible(b.lower)) continue;
					const aCenter = (y(a.upper) + y(a.lower)) / 2;
					const bCenter = (y(b.upper) + y(b.lower)) / 2;
					const aSpan = y(a[edge]) - aCenter;
					const bSpan = y(b[edge]) - bCenter;
					ctx.moveTo(x(i - 1), aCenter + (aSpan * strip) / 8);
					ctx.lineTo(x(i), bCenter + (bSpan * strip) / 8);
					ctx.lineTo(x(i), bCenter + (bSpan * (strip + 1)) / 8);
					ctx.lineTo(x(i - 1), aCenter + (aSpan * (strip + 1)) / 8);
					ctx.closePath();
				}
				ctx.fill();
			}
		}
	} else {
		ctx.fillStyle = 'rgba(66, 133, 244, 0.10)';
		// Separate quadrilaterals leave gaps at unavailable or nonpositive lower bands.
		for (let i = start + 1; i <= end; i++) {
			const a = bollinger.values[i - 1];
			const b = bollinger.values[i];
			if (!a || !b || !visible(a.lower) || !visible(b.lower)) continue;
			ctx.beginPath();
			ctx.moveTo(x(i - 1), y(a.upper));
			ctx.lineTo(x(i), y(b.upper));
			ctx.lineTo(x(i), y(b.lower));
			ctx.lineTo(x(i - 1), y(a.lower));
			ctx.closePath();
			ctx.fill();
		}
	}

	ctx.lineWidth = 1;
	for (const band of ['upper', 'middle', 'lower'] as const) {
		if (neon) {
			const colors = { upper: '#c084ff', middle: '#ffc575', lower: '#59afff' };
			ctx.strokeStyle = colors[band];

			ctx.setLineDash(band === 'middle' ? [5, 5] : []);
			ctx.lineJoin = 'round';
		} else {
			ctx.strokeStyle = band === 'middle' ? '#f5b942' : '#4285f4';
		}
		ctx.beginPath();
		let connected = false;
		for (let i = start; i <= end; i++) {
			const value = bollinger.values[i]?.[band];
			if (value == null || !visible(value)) {
				connected = false;
				continue;
			}
			if (connected) ctx.lineTo(x(i), y(value));
			else ctx.moveTo(x(i), y(value));
			connected = true;
		}
		ctx.stroke();
	}
	if (neon) ctx.restore();
}
