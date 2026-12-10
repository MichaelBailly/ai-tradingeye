<script lang="ts">
	import {
		MIN_RSI_PANE_HEIGHT,
		MAX_RSI_PANE_HEIGHT,
		DEFAULT_RSI_PANE_HEIGHT,
		clampRsiPaneHeight
	} from '#lib/chart/rsiPaneHeight.ts';
	import { ChartController } from '#lib/chart/controller.ts';
	import type { DrawingGeometry } from '#lib/chart/drawings.ts';
	import { attachChartInteractions } from '#lib/chart/interactions.ts';
	import { formatCandleCountdown } from '#lib/chart/lastPrice.ts';
	import {
		loadDefaultRectangleStyle,
		loadDefaultFibonacciStyle,
		saveDefaultFibonacciStyle,
		loadPriceScalePreferences,
		loadRsiPaneHeight,
		saveRsiPaneHeight,
		saveDefaultRectangleStyle,
		savePriceScalePreferences
	} from '#lib/chart/preferences.ts';
	import { formatPrice } from '#lib/chart/priceScale.ts';
	import { renderChart } from '#lib/chart/renderer.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import type { ChartRenderState, PriceScaleMode } from '#lib/chart/types.ts';
	import { applyDrawingUpdate } from '#lib/types/drawings.ts';
	import type {
		Drawing,
		DrawingTool,
		DrawingDraft,
		FibonacciRetracementStyle,
		RectangleStyle
	} from '#lib/types/drawings.ts';
	import FibonacciSettingsModal from './FibonacciSettingsModal.svelte';
	import OhlcvLegend from './OhlcvLegend.svelte';
	import FibonacciFloatingToolbar from './FibonacciFloatingToolbar.svelte';
	import RectangleFloatingToolbar from './RectangleFloatingToolbar.svelte';
	import RectangleSettingsModal from './RectangleSettingsModal.svelte';
	import BollingerSettingsModal from './BollingerSettingsModal.svelte';
	import type { BollingerValue } from '#lib/chart/bollinger.ts';
	import RsiSettingsModal from './RsiSettingsModal.svelte';
	import type { Candle, Timeframe } from '#lib/types/market.ts';

	interface Props {
		candles: Candle[];
		pair: string;
		timeframe: Timeframe;
		priceDecimals?: number;
		stale?: boolean;
		bollingerEnabled?: boolean;
		bollingerLength?: number;
		bollingerMultiplier?: number;
		onBollingerLengthChange?: (length: number) => void;
		onBollingerMultiplierChange?: (multiplier: number) => void;
		rsiEnabled?: boolean;
		rsiLength?: number;
		onRsiLengthChange?: (length: number) => void;
		timezone?: TimezoneMode;
		drawings?: Drawing[];
		selectedDrawingId?: string | null;
		activeTool?: DrawingTool;
		defaultRectangleStyle?: RectangleStyle;
		onActiveToolChange?: (tool: DrawingTool) => void;
		onSelectedDrawingChange?: (drawingId: string | null) => void;
		onCreateDrawing?: (draft: DrawingDraft) => void;
		onUpdateDrawingPoints?: (drawingId: string, points: Drawing['points']) => void;
		onUpdateDrawingStyle?: (drawingId: string, style: Drawing['style']) => void;
		onDeleteDrawing?: (drawingId: string) => void;
		onOpenSettings?: (drawingId: string) => void;
		controller?: ChartController;
	}

	let {
		candles,
		pair,
		timeframe,
		priceDecimals = undefined,
		stale = false,
		bollingerEnabled = false,
		bollingerLength = 20,
		bollingerMultiplier = 2,
		onBollingerLengthChange = undefined,
		onBollingerMultiplierChange = undefined,
		rsiEnabled = false,
		rsiLength = 14,
		onRsiLengthChange = undefined,
		timezone = 'local',
		drawings = [],
		selectedDrawingId = undefined,
		activeTool = 'pointer',
		defaultRectangleStyle = undefined,
		onActiveToolChange = undefined,
		onSelectedDrawingChange = undefined,
		onCreateDrawing = undefined,
		onUpdateDrawingPoints = undefined,
		onUpdateDrawingStyle = undefined,
		onDeleteDrawing = undefined,
		onOpenSettings = undefined,
		controller = new ChartController()
	}: Props = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let autoFit = $state(true);
	let bollingerSettingsOpen = $state(false);
	let bollingerValue = $state<BollingerValue | null>(null);
	$effect(() => controller.setBollingerEnabled(bollingerEnabled));
	$effect(() =>
		controller.setBollingerSettings({ length: bollingerLength, multiplier: bollingerMultiplier })
	);
	let rsiSettingsOpen = $state(false);
	let rsiReadout = $state('—');
	let rsiInsufficient = $state(true);
	let rsiTop = $state(0);
	const minRsiHeightPercent = MIN_RSI_PANE_HEIGHT * 100;
	const maxRsiHeightPercent = MAX_RSI_PANE_HEIGHT * 100;
	let rsiHeightPercent = $state(DEFAULT_RSI_PANE_HEIGHT * 100);
	$effect(() => controller.setRsiEnabled(rsiEnabled));
	$effect(() => controller.setRsiLength(rsiLength));
	let priceScaleMode: PriceScaleMode = $state('linear');
	let hoveredCandleIndex: number | null = $state(null);
	let nowMs = $state(Date.now());
	let selectedDrawing = $state<Drawing | null>(null);
	const selectedRectangle = $derived(
		selectedDrawing?.type === 'rectangle' ? selectedDrawing : null
	);
	const selectedFibonacci = $derived(
		selectedDrawing?.type === 'fibonacci_retracement' ? selectedDrawing : null
	);
	let selectedGeometry = $state<DrawingGeometry | null>(null);
	let settingsDrawingId = $state<string | null>(null);
	let settingsDrawing = $state<Drawing | null>(null);
	const settingsRectangle = $derived(
		settingsDrawing?.type === 'rectangle' ? settingsDrawing : null
	);
	const settingsFibonacci = $derived(
		settingsDrawing?.type === 'fibonacci_retracement' ? settingsDrawing : null
	);
	let plotBounds = $state<{ width: number; height: number }>({ width: 0, height: 0 });

	const STYLE_COMMIT_DEBOUNCE_MS = 150;
	let pendingStyleTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingStyleCommit: { id: string; style: Drawing['style'] } | null = null;

	function flushPendingStyleCommit(): void {
		if (pendingStyleTimer !== null) {
			clearTimeout(pendingStyleTimer);
			pendingStyleTimer = null;
		}
		if (pendingStyleCommit !== null) {
			const pending = pendingStyleCommit;
			pendingStyleCommit = null;
			onUpdateDrawingStyle?.(pending.id, pending.style);
		}
	}

	function applyDrawingStyle(drawingId: string, style: Drawing['style']): void {
		controller.updateDrawingStyle(drawingId, style);
		if ('borderColor' in style) {
			controller.setDefaultRectangleStyle(style);
			saveDefaultRectangleStyle(style);
		} else {
			controller.setDefaultFibonacciStyle(style);
			saveDefaultFibonacciStyle(style);
		}
	}

	function handlePreviewDrawingStyle(drawingId: string, style: Drawing['style']): void {
		applyDrawingStyle(drawingId, style);
		if (pendingStyleCommit && pendingStyleCommit.id !== drawingId) {
			flushPendingStyleCommit();
		}
		pendingStyleCommit = { id: drawingId, style: { ...style } };
		if (pendingStyleTimer !== null) {
			clearTimeout(pendingStyleTimer);
		}
		pendingStyleTimer = setTimeout(() => {
			flushPendingStyleCommit();
		}, STYLE_COMMIT_DEBOUNCE_MS);
	}

	function handleCommitDrawingStyle(drawingId: string, style: Drawing['style']): void {
		applyDrawingStyle(drawingId, style);
		if (pendingStyleTimer !== null) {
			clearTimeout(pendingStyleTimer);
			pendingStyleTimer = null;
		}
		pendingStyleCommit = null;
		onUpdateDrawingStyle?.(drawingId, { ...style });
	}

	function handleCommitDrawingPoints(drawingId: string, points: Drawing['points']): void {
		controller.updateDrawingPoints(drawingId, points);
		onUpdateDrawingPoints?.(drawingId, [{ ...points[0] }, { ...points[1] }]);
	}

	function handleOpenSettings(drawingId: string): void {
		bollingerSettingsOpen = false;
		rsiSettingsOpen = false;
		const found = controller.getRenderState().drawings.find((d) => d.id === drawingId);
		if (found) {
			settingsDrawingId = drawingId;
			settingsDrawing = found;
		}
		onOpenSettings?.(drawingId);
	}

	function handleCloseSettings(): void {
		flushPendingStyleCommit();
		settingsDrawingId = null;
		settingsDrawing = null;
	}

	const hoveredCandle = $derived(
		hoveredCandleIndex !== null && hoveredCandleIndex >= 0 && hoveredCandleIndex < candles.length
			? candles[hoveredCandleIndex]
			: null
	);
	const latestCandle = $derived(candles.length > 0 ? candles[candles.length - 1] : null);
	const legendCandle = $derived(hoveredCandle ?? latestCandle);
	const lastPriceLabel = $derived(
		latestCandle ? formatPrice(latestCandle.close, priceDecimals) : ''
	);
	const countdownLabel = $derived(
		latestCandle ? formatCandleCountdown(timeframe, nowMs, latestCandle.openTime) : ''
	);

	let previousPair: string | undefined;
	let previousTimeframe: Timeframe | undefined;
	let hasInitializedCandles = false;

	$effect(() => {
		const fraction = loadRsiPaneHeight();
		rsiHeightPercent = fraction * 100;
		controller.setRsiHeightFraction(fraction);
	});

	$effect(initializePriceScalePreferences);
	function initializePriceScalePreferences() {
		const saved = loadPriceScalePreferences();
		controller.setAutoFit(saved.autoFit);
		controller.setPriceScaleMode(saved.mode);
		autoFit = saved.autoFit;
		priceScaleMode = saved.mode;
	}

	$effect(initializeFibonacciStyle);
	function initializeFibonacciStyle() {
		controller.setDefaultFibonacciStyle(loadDefaultFibonacciStyle());
	}

	$effect(syncDefaultRectangleStyle);
	function syncDefaultRectangleStyle() {
		if (defaultRectangleStyle) {
			controller.setDefaultRectangleStyle(defaultRectangleStyle);
		} else {
			controller.setDefaultRectangleStyle(loadDefaultRectangleStyle());
		}
	}

	$effect(syncCandles);
	function syncCandles() {
		const nextCandles = candles;
		const nextPair = pair;
		const nextTimeframe = timeframe;

		if (previousPair === undefined || previousPair !== nextPair || !hasInitializedCandles) {
			controller.setCandles(nextCandles);
			hoveredCandleIndex = null;
			if (previousPair !== undefined && previousPair !== nextPair) {
				settingsDrawingId = null;
				settingsDrawing = null;
			}
		} else if (previousTimeframe !== nextTimeframe) {
			controller.switchCandlesForTimeframe(nextCandles, nextTimeframe);
			hoveredCandleIndex = null;
		} else {
			controller.updateCandlesLive(nextCandles);
		}

		previousPair = nextPair;
		previousTimeframe = nextTimeframe;
		hasInitializedCandles = nextCandles.length > 0;
	}

	$effect(startClock);
	function startClock() {
		const tick = () => {
			const now = Date.now();
			nowMs = now;
			controller.setNowMs(now);
		};
		tick();
		const interval = setInterval(tick, 1000);
		return () => {
			clearInterval(interval);
		};
	}

	$effect(syncPriceDecimals);
	function syncPriceDecimals() {
		controller.setPriceDecimals(priceDecimals);
	}

	$effect(syncTimeframe);
	function syncTimeframe() {
		controller.setTimeframe(timeframe);
	}

	$effect(syncTimezone);
	function syncTimezone() {
		controller.setTimezone(timezone);
	}

	$effect(syncDrawings);
	function syncDrawings() {
		controller.setDrawings(
			drawings.map((drawing) =>
				pendingStyleCommit?.id === drawing.id
					? applyDrawingUpdate(drawing, { style: pendingStyleCommit.style })
					: drawing
			)
		);
	}

	$effect(syncSelection);
	function syncSelection() {
		if (selectedDrawingId !== undefined) {
			controller.setSelectedDrawingId(selectedDrawingId);
		}
	}

	$effect(syncActiveTool);
	function syncActiveTool() {
		controller.setActiveTool(activeTool);
	}

	function captureContainer(element: HTMLDivElement) {
		containerEl = element;
		return () => {
			containerEl = undefined;
		};
	}

	function captureCanvas(element: HTMLCanvasElement) {
		canvasEl = element;
		return () => {
			canvasEl = undefined;
		};
	}

	function handlePointerMove(event: PointerEvent): void {
		const canvas = canvasEl;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;
		controller.setCrosshairPointer(x, y);
		const renderState = controller.getRenderState();
		hoveredCandleIndex = renderState.crosshair?.candleIndex ?? null;
	}

	function handlePointerLeave(): void {
		controller.clearCrosshair();
		hoveredCandleIndex = null;
	}

	$effect(attachCanvas);
	function attachCanvas() {
		const container = containerEl;
		const canvas = canvasEl;
		if (!container || !canvas) return;

		let cssWidth = 0;
		let cssHeight = 0;
		let dpr = Math.max(1, window.devicePixelRatio || 1);
		let rafId: number | null = null;
		let lastFrameTime: number | null = null;

		const syncPriceScaleControls = (state: ChartRenderState) => {
			const { priceScale } = state;
			if (priceScale.autoFit !== autoFit || priceScale.mode !== priceScaleMode) {
				autoFit = priceScale.autoFit;
				priceScaleMode = priceScale.mode;
				savePriceScalePreferences({
					autoFit: priceScale.autoFit,
					mode: priceScale.mode
				});
			}
		};

		const syncDrawingOverlays = (state: ChartRenderState) => {
			const { layout } = state;
			if (plotBounds.width !== layout.plotWidth || plotBounds.height !== layout.plotHeight) {
				plotBounds = { width: layout.plotWidth, height: layout.plotHeight };
			}

			const selectedId = state.selectedDrawingId;
			if (pendingStyleCommit && pendingStyleCommit.id !== selectedId) {
				flushPendingStyleCommit();
			}

			if (settingsDrawingId !== null) {
				const foundSettings = state.drawings.find((d) => d.id === settingsDrawingId);
				if (!foundSettings || selectedId !== settingsDrawingId) {
					settingsDrawingId = null;
					settingsDrawing = null;
				} else {
					settingsDrawing = foundSettings;
				}
			}

			const found = state.drawings.find((drawing) => drawing.id === selectedId);
			selectedDrawing = found ?? null;
			selectedGeometry = found ? controller.getDrawingGeometry(found.id) : null;
		};

		const syncUiFromController = () => {
			const state = controller.getRenderState();
			syncPriceScaleControls(state);
			syncDrawingOverlays(state);
			rsiTop = state.layout.plotHeight;
			hoveredCandleIndex = state.crosshair?.candleIndex ?? null;
			const selectedIndex = hoveredCandleIndex ?? state.candles.length - 1;
			bollingerValue = state.bollinger?.values[selectedIndex] ?? null;
			const selectedValue = state.rsi?.values[selectedIndex];
			rsiReadout = selectedValue == null ? '—' : selectedValue.toFixed(2);
			rsiInsufficient = !state.rsi?.values.some((value) => value !== null);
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
			syncUiFromController();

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
			syncUiFromController();
			scheduleDraw();
		});

		const detachInteractions = attachChartInteractions(canvas, controller, {
			onCreateDrawing: (draft) => onCreateDrawing?.(draft),
			onActiveToolChange: (tool) => onActiveToolChange?.(tool),
			onSelectedDrawingChange: (id) => onSelectedDrawingChange?.(id),
			onUpdateDrawingPoints: (id, points) => onUpdateDrawingPoints?.(id, points),
			onDeleteDrawing: (id) => onDeleteDrawing?.(id),
			onOpenSettings: (id) => handleOpenSettings(id)
		});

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
			flushPendingStyleCommit();
			detachInteractions();
			unsubscribe();
			observer.disconnect();
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
			}
		};
	}

	function resizeRsi(percent: number): void {
		rsiHeightPercent = Math.round(clampRsiPaneHeight(Math.round(percent) / 100) * 100);
		controller.setRsiHeightFraction(rsiHeightPercent / 100);
		saveRsiPaneHeight(rsiHeightPercent / 100);
	}

	let dividerDrag: { pointerId: number; y: number; percent: number } | null = null;
	$effect(() => {
		if (!rsiEnabled) {
			dividerDrag = null;
			rsiSettingsOpen = false;
		}
	});

	function handleDividerPointerdown(event: PointerEvent): void {
		if (event.button !== 0 || dividerDrag) return;
		event.preventDefault();
		event.stopPropagation();
		const divider = event.currentTarget as HTMLElement;
		divider.focus();
		dividerDrag = { pointerId: event.pointerId, y: event.clientY, percent: rsiHeightPercent };
		// Synthetic events and cancelled pointers may no longer be active.
		try {
			divider.setPointerCapture(event.pointerId);
		} catch {
			/* No active pointer. */
		}
	}

	function handleDividerPointermove(event: PointerEvent): void {
		if (!dividerDrag || dividerDrag.pointerId !== event.pointerId) return;
		event.preventDefault();
		event.stopPropagation();
		const height = controller.getRenderState().layout.height;
		if (height > 0)
			resizeRsi(dividerDrag.percent + ((dividerDrag.y - event.clientY) / height) * 100);
	}

	function handleDividerPointerend(event: PointerEvent): void {
		if (dividerDrag?.pointerId !== event.pointerId) return;
		event.stopPropagation();
		dividerDrag = null;
		const divider = event.currentTarget as HTMLElement;
		if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
	}

	function handleDividerKeydown(event: KeyboardEvent): void {
		// Keep all chart shortcuts local while this control has focus.
		event.stopPropagation();
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		let next: number;
		switch (event.key) {
			case 'ArrowUp':
				next = rsiHeightPercent + 1;
				break;
			case 'ArrowDown':
				next = rsiHeightPercent - 1;
				break;
			case 'Home':
				next = minRsiHeightPercent;
				break;
			case 'End':
				next = maxRsiHeightPercent;
				break;
			default:
				return;
		}
		event.preventDefault();
		resizeRsi(next);
	}

	function handleToggleAuto() {
		controller.toggleAutoFit();
	}

	function handleToggleLog() {
		controller.togglePriceScaleMode();
	}
</script>

<div
	{@attach captureContainer}
	class="chart-container relative h-full w-full overflow-hidden bg-[#131722] select-none"
	data-pair={pair}
	data-timeframe={timeframe}
	data-price-decimals={priceDecimals ?? ''}
	data-stale={stale ? 'true' : 'false'}
	data-last-price={lastPriceLabel}
	data-countdown={countdownLabel}
	data-drawing-count={drawings.length}
>
	<OhlcvLegend {pair} {timeframe} candle={legendCandle} {priceDecimals} />
	<canvas
		{@attach captureCanvas}
		data-testid="candlestick-canvas"
		aria-label="{pair} {timeframe} candlestick chart"
		class="chart-canvas absolute inset-0 block h-full w-full cursor-crosshair touch-none"
		onpointermove={handlePointerMove}
		onpointerleave={handlePointerLeave}
	></canvas>

	{#if bollingerEnabled}
		<div
			data-testid="bollinger-readout"
			class="pointer-events-none absolute top-9 left-3 z-10 flex flex-wrap items-center gap-2 text-xs text-[#b2b5be]"
			data-suppress-chart-shortcuts="true"
		>
			<span>Bollinger Bands ({bollingerLength}, {bollingerMultiplier})</span>
			<span class="text-[#4285f4]">
				Upper {bollingerValue ? formatPrice(bollingerValue.upper, priceDecimals) : '—'}
			</span>
			<span class="text-[#f5b942]">
				Middle {bollingerValue ? formatPrice(bollingerValue.middle, priceDecimals) : '—'}
			</span>
			<span class="text-[#4285f4]">
				Lower {bollingerValue ? formatPrice(bollingerValue.lower, priceDecimals) : '—'}
			</span>
			{#if legendCandle && !legendCandle.isClosed}<span>Forming</span>{/if}
			{#if !bollingerValue}<span>Insufficient history</span>{/if}
			<button
				type="button"
				aria-label="Bollinger Bands settings"
				class="pointer-events-auto rounded px-1 hover:bg-[#2a2e39]"
				onclick={() => {
					handleCloseSettings();
					rsiSettingsOpen = false;
					bollingerSettingsOpen = true;
				}}
			>
				⚙
			</button>
		</div>
	{/if}
	{#if bollingerEnabled && bollingerSettingsOpen}
		<BollingerSettingsModal
			length={bollingerLength}
			multiplier={bollingerMultiplier}
			onLengthChange={(length: number) => onBollingerLengthChange?.(length)}
			onMultiplierChange={(multiplier: number) => onBollingerMultiplierChange?.(multiplier)}
			onClose={() => {
				bollingerSettingsOpen = false;
			}}
		/>
	{/if}
	{#if rsiEnabled}
		<!-- A focusable separator is the ARIA window splitter pattern. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<div
			role="separator"
			tabindex="0"
			aria-label="RSI Pane height"
			aria-orientation="horizontal"
			aria-valuemin={minRsiHeightPercent}
			aria-valuemax={maxRsiHeightPercent}
			aria-valuenow={rsiHeightPercent}
			aria-valuetext="{rsiHeightPercent}% of chart height"
			data-suppress-chart-shortcuts="true"
			class="rsi-divider"
			style:top="{rsiTop - 4}px"
			onkeydown={handleDividerKeydown}
			onpointerdown={handleDividerPointerdown}
			onpointermove={handleDividerPointermove}
			onpointerup={handleDividerPointerend}
			onpointercancel={handleDividerPointerend}
			onlostpointercapture={handleDividerPointerend}
		></div>
		<div data-testid="rsi-readout" class="rsi-readout" style:top="{rsiTop + 6}px">
			RSI ({rsiLength}) {rsiReadout}
			<button
				type="button"
				aria-label="RSI Settings"
				title="RSI Settings"
				aria-haspopup="dialog"
				data-suppress-chart-shortcuts="true"
				class="pointer-events-auto ml-1 inline-flex h-6 w-6 items-center justify-center rounded text-[#787b86] hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
				onclick={() => {
					handleCloseSettings();
					bollingerSettingsOpen = false;
					rsiSettingsOpen = true;
				}}
			>
				<svg
					width="14"
					height="14"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.4"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<circle cx="8" cy="8" r="2.2" />
					<path
						d="M8 2.2v1.3M8 12.5v1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M2.2 8h1.3M12.5 8h1.3M3.9 12.1l.9-.9M11.2 4.8l.9-.9"
					/>
				</svg>
			</button>
			{#if legendCandle && !legendCandle.isClosed}<span>Forming</span>{/if}
			{#if rsiInsufficient}<span>Insufficient history</span>{/if}
		</div>
	{/if}

	{#if selectedRectangle && selectedGeometry && plotBounds.width > 0 && plotBounds.height > 0}
		<RectangleFloatingToolbar
			drawing={selectedRectangle}
			geometry={selectedGeometry}
			plotWidth={plotBounds.width}
			plotHeight={plotBounds.height}
			onPreviewStyle={(style: RectangleStyle) => {
				if (selectedRectangle) {
					handlePreviewDrawingStyle(selectedRectangle.id, style);
				}
			}}
			onCommitStyle={(style: RectangleStyle) => {
				if (selectedRectangle) {
					handleCommitDrawingStyle(selectedRectangle.id, style);
				}
			}}
			onDelete={() => {
				if (selectedRectangle) {
					const id = selectedRectangle.id;
					if (pendingStyleTimer !== null) {
						clearTimeout(pendingStyleTimer);
						pendingStyleTimer = null;
					}
					pendingStyleCommit = null;
					controller.setSelectedDrawingId(null);
					onSelectedDrawingChange?.(null);
					onDeleteDrawing?.(id);
				}
			}}
			onOpenSettings={() => {
				if (selectedRectangle) {
					handleOpenSettings(selectedRectangle.id);
				}
			}}
		/>
	{/if}

	{#if selectedFibonacci && selectedGeometry && plotBounds.width > 0 && plotBounds.height > 0}
		<FibonacciFloatingToolbar
			onOpenSettings={() => {
				if (selectedFibonacci) handleOpenSettings(selectedFibonacci.id);
			}}
			drawing={selectedFibonacci}
			geometry={selectedGeometry}
			plotWidth={plotBounds.width}
			plotHeight={plotBounds.height}
			onCommitStyle={(style: FibonacciRetracementStyle) => {
				if (selectedFibonacci) {
					const id = selectedFibonacci.id;
					handleCommitDrawingStyle(id, style);
				}
			}}
			onDelete={() => {
				if (selectedFibonacci) {
					const id = selectedFibonacci.id;
					controller.setSelectedDrawingId(null);
					onSelectedDrawingChange?.(null);
					onDeleteDrawing?.(id);
				}
			}}
		/>
	{/if}

	{#if rsiEnabled && rsiSettingsOpen}
		<RsiSettingsModal
			length={rsiLength}
			onLengthChange={(length: number) => onRsiLengthChange?.(length)}
			onClose={() => {
				rsiSettingsOpen = false;
			}}
		/>
	{/if}

	{#if settingsFibonacci}
		<FibonacciSettingsModal
			drawing={settingsFibonacci}
			{timezone}
			onPreviewStyle={(style: FibonacciRetracementStyle) => {
				if (settingsFibonacci) handlePreviewDrawingStyle(settingsFibonacci.id, style);
			}}
			onCommitPoints={(points: Drawing['points']) => {
				if (settingsFibonacci) handleCommitDrawingPoints(settingsFibonacci.id, points);
			}}
			onClose={handleCloseSettings}
		/>
	{/if}

	{#if settingsRectangle}
		<RectangleSettingsModal
			drawing={settingsRectangle}
			{timezone}
			{priceDecimals}
			onPreviewStyle={(style: RectangleStyle) => {
				if (settingsRectangle) {
					handlePreviewDrawingStyle(settingsRectangle.id, style);
				}
			}}
			onCommitStyle={(style: RectangleStyle) => {
				if (settingsRectangle) {
					handleCommitDrawingStyle(settingsRectangle.id, style);
				}
			}}
			onCommitPoints={(points: Drawing['points']) => {
				if (settingsRectangle) {
					handleCommitDrawingPoints(settingsRectangle.id, points);
				}
			}}
			onClose={handleCloseSettings}
		/>
	{/if}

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
	.rsi-divider {
		position: absolute;
		left: 0;
		right: 0;
		height: 8px;
		z-index: 2;
		cursor: ns-resize;
		touch-action: none;
	}
	.rsi-divider::after {
		content: '';
		position: absolute;
		top: 4px;
		left: 0;
		right: 0;
		height: 1px;
		background: #2a2e39;
	}
	.rsi-divider:hover,
	.rsi-divider:focus-visible {
		background: #b39ddb55;
		outline: 1px solid #b39ddb;
	}

	.rsi-readout {
		position: absolute;
		left: 8px;
		z-index: 1;
		pointer-events: none;
		color: #b39ddb;
		font:
			11px ui-monospace,
			monospace;
	}
	.rsi-readout span {
		margin-left: 8px;
		color: #787b86;
	}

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
