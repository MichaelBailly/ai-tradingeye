<script lang="ts">
	import { ChartController } from '#lib/chart/controller.ts';
	import { attachChartInteractions } from '#lib/chart/interactions.ts';
	import { loadPriceScalePreferences, savePriceScalePreferences } from '#lib/chart/preferences.ts';
	import { renderChart } from '#lib/chart/renderer.ts';
	import type { PriceScaleMode } from '#lib/chart/types.ts';
	import type { Candle, Timeframe } from '#lib/types/market.ts';

	interface Props {
		candles: Candle[];
		pair: string;
		timeframe: Timeframe;
		stale?: boolean;
		controller?: ChartController;
	}

	let {
		candles,
		pair,
		timeframe,
		stale = false,
		controller = new ChartController()
	}: Props = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let autoFit = $state(true);
	let priceScaleMode: PriceScaleMode = $state('linear');

	$effect(() => {
		const saved = loadPriceScalePreferences();
		controller.setAutoFit(saved.autoFit);
		controller.setPriceScaleMode(saved.mode);
		autoFit = saved.autoFit;
		priceScaleMode = saved.mode;
	});

	$effect(() => {
		controller.setCandles(candles);
	});

	$effect(() => {
		const container = containerEl;
		const canvas = canvasEl;
		if (!container || !canvas) return;

		let cssWidth = 0;
		let cssHeight = 0;
		let dpr = Math.max(1, window.devicePixelRatio || 1);
		let rafId: number | null = null;
		let lastFrameTime: number | null = null;

		const syncPriceScaleControls = () => {
			const { priceScale } = controller.getRenderState();
			if (priceScale.autoFit !== autoFit || priceScale.mode !== priceScaleMode) {
				autoFit = priceScale.autoFit;
				priceScaleMode = priceScale.mode;
				savePriceScalePreferences({
					autoFit: priceScale.autoFit,
					mode: priceScale.mode
				});
			}
		};

		const syncCanvasSize = (width: number, height: number) => {
			cssWidth = Math.max(0, Math.floor(width));
			cssHeight = Math.max(0, Math.floor(height));
			dpr = Math.max(1, window.devicePixelRatio || 1);

			const backingWidth = Math.round(cssWidth * dpr);
			const backingHeight = Math.round(cssHeight * dpr);
			if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
				canvas.width = backingWidth;
				canvas.height = backingHeight;
				controller.markDirty();
			}
			controller.resize(cssWidth, cssHeight);
		};

		const drawFrame = (now: number) => {
			rafId = null;

			const dtMs = lastFrameTime !== null ? now - lastFrameTime : 16;
			lastFrameTime = now;

			const animating = controller.stepAnimation(dtMs);
			syncPriceScaleControls();

			if (controller.consumeDirty() && cssWidth > 0 && cssHeight > 0) {
				const ctx = canvas.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					renderChart(ctx, controller.getRenderState());
				}
			}

			if (animating || controller.hasActiveAnimation()) {
				scheduleDraw();
			} else {
				lastFrameTime = null;
			}
		};

		const scheduleDraw = () => {
			if (rafId !== null) return;
			rafId = requestAnimationFrame(drawFrame);
		};

		const unsubscribe = controller.subscribe(() => {
			syncPriceScaleControls();
			scheduleDraw();
		});

		const detachInteractions = attachChartInteractions(canvas, controller);

		const observer = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (!entry) return;
			syncCanvasSize(entry.contentRect.width, entry.contentRect.height);
			scheduleDraw();
		});
		observer.observe(container);

		const rect = container.getBoundingClientRect();
		syncCanvasSize(rect.width, rect.height);
		scheduleDraw();

		return () => {
			detachInteractions();
			unsubscribe();
			observer.disconnect();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
		};
	});

	function handleToggleAuto() {
		controller.toggleAutoFit();
	}

	function handleToggleLog() {
		controller.togglePriceScaleMode();
	}
</script>

<div
	bind:this={containerEl}
	class="chart-container relative h-full w-full overflow-hidden bg-[#131722] select-none"
	data-pair={pair}
	data-timeframe={timeframe}
	data-stale={stale ? 'true' : 'false'}
>
	<canvas
		bind:this={canvasEl}
		data-testid="candlestick-canvas"
		aria-label="{pair} {timeframe} candlestick chart"
		class="chart-canvas absolute inset-0 block h-full w-full touch-none"
	></canvas>

	<div
		class="price-scale-controls absolute right-0 bottom-0 z-10 flex h-[28px] min-w-[76px] items-center justify-center gap-1 border-t border-l border-[#2a2e39] bg-[#131722] px-1"
		role="group"
		aria-label="Price Scale controls"
	>
		<button
			type="button"
			data-testid="toggle-auto"
			aria-pressed={autoFit}
			title="Toggle auto-fit Price Scale"
			onclick={handleToggleAuto}
			class="rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors {autoFit
				? 'bg-[#2962ff]/25 text-[#5b9cf6]'
				: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
		>
			Auto
		</button>
		<button
			type="button"
			data-testid="toggle-log"
			aria-pressed={priceScaleMode === 'log'}
			title="Toggle logarithmic Price Scale"
			onclick={handleToggleLog}
			class="rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors {priceScaleMode ===
			'log'
				? 'bg-[#2962ff]/25 text-[#5b9cf6]'
				: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
		>
			Log
		</button>
	</div>
</div>

<style>
	.chart-container {
		position: relative;
		width: 100%;
		height: 100%;
		overflow: hidden;
		background-color: #131722;
	}

	.chart-canvas {
		position: absolute;
		inset: 0;
		display: block;
		width: 100%;
		height: 100%;
		touch-action: none;
	}

	.price-scale-controls {
		position: absolute;
		right: 0;
		bottom: 0;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: center;
		height: 28px;
		min-width: 76px;
		background-color: #131722;
	}
</style>
