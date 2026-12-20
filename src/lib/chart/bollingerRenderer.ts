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
	ctx.fillStyle = 'rgba(66, 133, 244, 0.10)';
	// Separate quadrilaterals leave gaps at every unavailable or nonpositive lower band.
	for (let i = start + 1; i <= end; i++) {
		const a = bollinger.values[i - 1];
		const b = bollinger.values[i];
		if (!a || !b || !visible(a.lower) || !visible(b.lower)) continue;
		if (neon) {
			// Fade each edge toward the middle, following the channel as it changes width.
			const wash = ctx.createLinearGradient(
				0,
				(y(a.upper) + y(b.upper)) / 2,
				0,
				(y(a.lower) + y(b.lower)) / 2
			);
			wash.addColorStop(0, '#ae60ff30');
			wash.addColorStop(0.5, '#6848fc06');
			wash.addColorStop(1, '#278cff30');
			ctx.fillStyle = wash;
		}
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
		if (neon) {
			const colors = { upper: '#c084ff', middle: '#ffc575', lower: '#59afff' };
			ctx.strokeStyle = colors[band];
			ctx.shadowColor = colors[band];
			ctx.shadowBlur = (band === 'middle' ? 0 : 5) * ctx.getTransform().a;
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
