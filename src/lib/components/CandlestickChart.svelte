<script lang="ts">
	import { ChartController } from '#lib/chart/controller.ts';
	import { renderChart } from '#lib/chart/renderer.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import OhlcvLegend from './OhlcvLegend.svelte';
	import type { Candle, Timeframe } from '#lib/types/market.ts';

	interface Props {
		candles: Candle[];
		pair: string;
		timeframe: Timeframe;
		stale?: boolean;
		timezone?: TimezoneMode;
		controller?: ChartController;
	}

	let {
		candles,
		pair,
		timeframe,
		stale = false,
		timezone = 'local',
		controller = new ChartController()
	}: Props = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let hoveredCandle: Candle | null = $state(null);

	const latestCandle = $derived(candles.length > 0 ? candles[candles.length - 1] : null);
	const legendCandle = $derived(hoveredCandle ?? latestCandle);

	let previousPair: string | undefined;
	let previousTimeframe: Timeframe | undefined;

	$effect(() => {
		const nextCandles = candles;
		const nextPair = pair;
		const nextTimeframe = timeframe;

		if (previousPair === undefined || previousPair !== nextPair) {
			controller.setCandles(nextCandles);
		} else if (previousTimeframe !== nextTimeframe) {
			controller.switchCandlesForTimeframe(nextCandles, nextTimeframe);
		} else {
			controller.setCandles(nextCandles);
		}

		previousPair = nextPair;
		previousTimeframe = nextTimeframe;
		hoveredCandle = null;
	});

	$effect(() => {
		controller.setTimeframe(timeframe);
	});

	$effect(() => {
		controller.setTimezone(timezone);
	});

	function handlePointerMove(event: PointerEvent): void {
		const canvas = canvasEl;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;
		controller.setCrosshairPointer(x, y);
		const renderState = controller.getRenderState();
		hoveredCandle = renderState.crosshair?.candle ?? null;
	}

	function handlePointerLeave(): void {
		controller.clearCrosshair();
		hoveredCandle = null;
	}

	$effect(() => {
		const container = containerEl;
		const canvas = canvasEl;
		if (!container || !canvas) return;

		let cssWidth = 0;
		let cssHeight = 0;
		let dpr = Math.max(1, window.devicePixelRatio || 1);
		let rafId: number | null = null;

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

		const drawFrame = () => {
			rafId = null;
			if (!controller.consumeDirty()) return;
			if (cssWidth <= 0 || cssHeight <= 0) return;

			const ctx = canvas.getContext('2d');
			if (!ctx) return;

			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			renderChart(ctx, controller.getRenderState());
		};

		const scheduleDraw = () => {
			if (rafId !== null) return;
			rafId = requestAnimationFrame(drawFrame);
		};

		const unsubscribe = controller.subscribe(scheduleDraw);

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
			unsubscribe();
			observer.disconnect();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
		};
	});
</script>

<div
	bind:this={containerEl}
	class="chart-container relative h-full w-full overflow-hidden bg-[#131722] select-none"
	data-pair={pair}
	data-timeframe={timeframe}
	data-stale={stale ? 'true' : 'false'}
>
	<OhlcvLegend {pair} {timeframe} candle={legendCandle} />
	<canvas
		bind:this={canvasEl}
		data-testid="candlestick-canvas"
		aria-label="{pair} {timeframe} candlestick chart"
		class="chart-canvas absolute inset-0 block h-full w-full cursor-crosshair"
		onpointermove={handlePointerMove}
		onpointerleave={handlePointerLeave}
	></canvas>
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
	}
</style>
