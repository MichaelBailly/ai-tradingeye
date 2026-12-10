import { priceToY } from './priceScale';
import { indexToX } from './timeScale';
import type { ChartRenderState } from './types';

/** Called inside the price pane clip, before Drawings and Candles. */
export function drawBollinger(ctx: CanvasRenderingContext2D, state: ChartRenderState): void {
	const { bollinger, viewportRange, viewport, layout, priceScale } = state;
	if (!bollinger) return;
	const start = Math.max(0, viewportRange.startIndex - 1);
	const end = Math.min(bollinger.values.length - 1, viewportRange.endIndex + 1);
	const x = (index: number) => indexToX(index, viewport, layout.plotWidth);
	const y = (price: number) =>
		priceToY(price, priceScale.min, priceScale.max, layout.plotHeight, priceScale.mode);
	const visible = (price: number) =>
		Number.isFinite(price) && (priceScale.mode !== 'log' || price > 0);
	ctx.fillStyle = 'rgba(66, 133, 244, 0.10)';
	// Separate quadrilaterals leave gaps at every unavailable or nonpositive lower band.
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
	ctx.lineWidth = 1;
	for (const band of ['upper', 'middle', 'lower'] as const) {
		ctx.strokeStyle = band === 'middle' ? '#f5b942' : '#4285f4';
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
}
