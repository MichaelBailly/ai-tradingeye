<script lang="ts">
	import { untrack } from 'svelte';
	import { DEFAULT_MAGNET_MODE, type MagnetMode } from '#lib/chart/magnet.ts';
	import RaySettingsModal from './RaySettingsModal.svelte';
	import RayFloatingToolbar from './RayFloatingToolbar.svelte';
	import type { RayStyle } from '#lib/types/drawings.ts';
	import {
		DEFAULT_CHART_APPEARANCE,
		deriveChartTheme,
		getEffectiveBottomBackgroundColor,
		getEffectiveTopBackgroundColor,
		type ChartAppearance
	} from '#lib/chart/appearance.ts';
	import type { RsiThresholds } from '#lib/chart/rsi.ts';
	import type { RsiAppearance, IndicatorElementAppearance } from '#lib/indicators/appearance.ts';
	import { get } from 'svelte/store';
	import {
		DEFAULT_APPLIED_INDICATOR_SETTINGS,
		type AppliedIndicatorSettings
	} from '#lib/indicators/appliedSettings.ts';
	import { createDrawingEditing, type DrawingEditing } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import {
		MIN_RSI_PANE_HEIGHT,
		MAX_RSI_PANE_HEIGHT,
		DEFAULT_RSI_PANE_HEIGHT,
		clampRsiPaneHeight
	} from '#lib/chart/rsiPaneHeight.ts';
	import { ChartController } from '#lib/chart/controller.ts';
	import { indexToTimestamp, timestampToIndex, type DrawingGeometry } from '#lib/chart/drawings.ts';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import { attachChartInteractions } from '#lib/chart/interactions.ts';
	import { formatCandleCountdown } from '#lib/chart/lastPrice.ts';
	import {
		loadPriceScalePreferences,
		loadRsiPaneHeight,
		saveRsiPaneHeight,
		savePriceScalePreferences,
		type PriceScalePreferences
	} from '#lib/chart/preferences.ts';
	import { formatPrice } from '#lib/chart/priceScale.ts';
	import { renderChart } from '#lib/chart/renderer.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import type { ChartRenderState, PriceScaleMode } from '#lib/chart/types.ts';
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
	import SettingsGearIcon from './SettingsGearIcon.svelte';
	import {
		parseInstrumentId,
		type AssetClass,
		type Candle,
		type Timeframe
	} from '#lib/types/market.ts';

	interface Props {
		editing?: DrawingEditing;
		templateCollection?: DrawingTemplateCollection;
		candles: Candle[];
		instrument: string;
		timeframe: Timeframe;
		priceDecimals?: number;
		volumeDecimals?: number;
		assetClass?: AssetClass;
		stale?: boolean;
		showCountdown?: boolean;
		chartAppearance?: ChartAppearance;
		indicatorSettings?: AppliedIndicatorSettings;
		onBollingerLengthChange?: (length: number) => void;
		onBollingerMultiplierChange?: (multiplier: number) => void;
		onBollingerReset?: () => void;
		onRsiSwingStrengthChange?: (value: number) => void;
		onRsiMaxPatternSpanChange?: (value: number) => void;
		onRsiDivergenceToggle?: () => void;
		onRsiFailureSwingsToggle?: () => void;
		onRsiThresholdsChange?: (thresholds: RsiThresholds) => void;
		onRsiLengthChange?: (length: number) => void;
		onRsiAppearanceChange?: (
			element: keyof RsiAppearance,
			appearance: IndicatorElementAppearance,
			preview?: boolean
		) => void;
		onRsiReset?: () => void;
		rsiPaneHeight?: number;
		onRsiPaneHeightChange?: (fraction: number) => void;
		priceScalePreferences?: PriceScalePreferences;
		onPriceScaleChange?: (preferences: PriceScalePreferences) => void;
		timezone?: TimezoneMode;
		drawings?: Drawing[];
		selectedDrawingId?: string | null;
		magnetMode?: MagnetMode;
		lockAllDrawings?: boolean;
		activeTool?: DrawingTool;
		defaultRectangleStyle?: RectangleStyle;
		onActiveToolChange?: (tool: DrawingTool) => void;
		onSelectedDrawingChange?: (drawingId: string | null) => void;
		onCreateDrawing?: (draft: DrawingDraft) => void;
		onUpdateDrawingPoints?: (drawingId: string, points: Drawing['points']) => void;
		onUpdateDrawingLock?: (drawingId: string, locked: boolean) => void;
		onUpdateDrawingStyle?: (drawingId: string, style: Drawing['style']) => void;
		onDeleteDrawing?: (drawingId: string) => void;
		onOpenSettings?: (drawingId: string) => void;
		controller?: ChartController;
	}

	let {
		editing: providedEditing = undefined,
		templateCollection = undefined,
		candles,
		instrument,
		timeframe,
		priceDecimals = undefined,
		volumeDecimals = undefined,
		assetClass = undefined,
		stale = false,
		showCountdown = true,
		chartAppearance = DEFAULT_CHART_APPEARANCE,
		indicatorSettings = DEFAULT_APPLIED_INDICATOR_SETTINGS,
		onBollingerLengthChange = undefined,
		onBollingerMultiplierChange = undefined,
		onBollingerReset = undefined,
		onRsiSwingStrengthChange = undefined,
		onRsiMaxPatternSpanChange = undefined,
		onRsiDivergenceToggle = undefined,
		onRsiFailureSwingsToggle = undefined,
		onRsiThresholdsChange = undefined,
		onRsiLengthChange = undefined,
		onRsiAppearanceChange = undefined,
		onRsiReset = undefined,
		rsiPaneHeight = undefined,
		onRsiPaneHeightChange = undefined,
		priceScalePreferences = undefined,
		onPriceScaleChange = undefined,
		timezone = 'local',
		drawings = [],
		selectedDrawingId = undefined,
		magnetMode = DEFAULT_MAGNET_MODE,
		lockAllDrawings = false,
		activeTool = 'pointer',
		defaultRectangleStyle = undefined,
		onActiveToolChange = undefined,
		onSelectedDrawingChange = undefined,
		onCreateDrawing = undefined,
		onUpdateDrawingPoints = undefined,
		onUpdateDrawingStyle = undefined,
		onUpdateDrawingLock = undefined,
		onDeleteDrawing = undefined,
		onOpenSettings = undefined,
		controller = new ChartController()
	}: Props = $props();

	let containerEl: HTMLDivElement | undefined = $state();
	let canvasEl: HTMLCanvasElement | undefined = $state();
	let autoFit = $state(true);
	let bollingerSettingsOpen = $state(false);
	let bollingerValue = $state<BollingerValue | null>(null);
	const { rsi, bollinger } = $derived(indicatorSettings);
	$effect(() => controller.applyIndicatorSettings(indicatorSettings));
	let rsiSettingsOpen = $state(false);
	let rsiReadout = $state('—');
	let rsiInsufficient = $state(true);
	let rsiTop = $state(0);
	const minRsiHeightPercent = MIN_RSI_PANE_HEIGHT * 100;
	const maxRsiHeightPercent = MAX_RSI_PANE_HEIGHT * 100;
	let rsiHeightPercent = $state(DEFAULT_RSI_PANE_HEIGHT * 100);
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
	const selectedRay = $derived(selectedDrawing?.type === 'ray' ? selectedDrawing : null);
	let selectedGeometry = $state<DrawingGeometry | null>(null);
	// Standalone hosts retain their callback contract through the same editing interface.
	const editing = initializeEditing();
	function initializeEditing() {
		return (
			providedEditing ??
			createDrawingEditing({
				instrument: '',
				persistence: {
					create: (input) => {
						let draft: DrawingDraft;
						switch (input.type) {
							case 'rectangle':
								draft = {
									type: 'rectangle',
									points: input.points,
									style: input.style
								};
								break;
							case 'ray':
								draft = {
									type: 'ray',
									points: input.points,
									style: input.style
								};
								break;
							case 'fibonacci_retracement':
								draft = {
									type: 'fibonacci_retracement',
									points: input.points,
									style: input.style
								};
								break;
						}
						onCreateDrawing?.(draft);
						return Promise.resolve();
					},
					update: (id, patch) => {
						if (patch.points) onUpdateDrawingPoints?.(id, patch.points);
						if (patch.style) onUpdateDrawingStyle?.(id, patch.style);
						if (patch.locked !== undefined) onUpdateDrawingLock?.(id, patch.locked);
						return Promise.resolve();
					},
					delete: (id) => {
						onDeleteDrawing?.(id);
						return Promise.resolve();
					}
				}
			})
		);
	}
	const settingsDrawing = $derived(
		$editing.drawings.find((d) => d.id === $editing.settingsDrawingId) ?? null
	);
	const settingsRectangle = $derived(
		settingsDrawing?.type === 'rectangle' ? settingsDrawing : null
	);
	const settingsFibonacci = $derived(
		settingsDrawing?.type === 'fibonacci_retracement' ? settingsDrawing : null
	);
	const settingsRay = $derived(settingsDrawing?.type === 'ray' ? settingsDrawing : null);
	let plotBounds = $state<{ width: number; height: number }>({ width: 0, height: 0 });
	const chartTheme = $derived(deriveChartTheme(chartAppearance));
	const effectiveTopBg = $derived(getEffectiveTopBackgroundColor(chartAppearance));
	const effectiveBottomBg = $derived(getEffectiveBottomBackgroundColor(chartAppearance));
	const containerBackground = $derived(
		chartTheme.backgroundGradient
			? `linear-gradient(to bottom, ${chartTheme.backgroundGradient.top}, ${chartTheme.backgroundGradient.bottom})`
			: chartTheme.background
	);

	$effect(() => {
		void chartTheme;
		controller.markDirty();
	});

	function handleCommitDrawingStyle(id: string, style: Drawing['style']): void {
		void editing.commitStyle(id, style);
	}
	function handleCommitDrawingPoints(id: string, points: Drawing['points']): void {
		void editing.commitPoints(id, points);
	}
	function handleOpenSettings(id: string): void {
		bollingerSettingsOpen = false;
		rsiSettingsOpen = false;
		editing.openSettings(id);
		onOpenSettings?.(id);
	}
	function handleCloseSettings(): void {
		editing.closeSettings();
	}
	function handleDeleteDrawing(id: string): void {
		void editing.delete(id);
		onSelectedDrawingChange?.(null);
	}
	function translateCopiedDrawing(snapshot: DrawingDraft, offset: number): DrawingDraft | null {
		const state = controller.getRenderState();
		const points = snapshot.points.map((point) => {
			const slot = timestampToIndex(point.time, state.candles, state.timeframe);
			if (slot === null) return null;
			const time = indexToTimestamp(
				controller.xToIndex(controller.indexToX(slot) + offset),
				state.candles,
				state.timeframe
			);
			const price = controller.yToPrice(controller.priceToY(point.price) + offset);
			return time === null || !Number.isFinite(time) || !Number.isFinite(price)
				? null
				: { time, price };
		});
		const firstPoint = points[0];
		const secondPoint = points[1];
		if (
			firstPoint === null ||
			firstPoint === undefined ||
			secondPoint === null ||
			secondPoint === undefined
		)
			return null;
		const translatedPoints: Drawing['points'] = [firstPoint, secondPoint];
		switch (snapshot.type) {
			case 'rectangle':
				return {
					type: 'rectangle',
					points: translatedPoints,
					style: { ...snapshot.style }
				};
			case 'ray':
				return {
					type: 'ray',
					points: translatedPoints,
					style: { ...snapshot.style }
				};
			case 'fibonacci_retracement':
				return {
					type: 'fibonacci_retracement',
					points: translatedPoints,
					style: structuredClone(snapshot.style)
				};
		}
	}

	const effectiveAssetClass = $derived.by((): AssetClass | undefined => {
		if (assetClass) return assetClass;
		const parsed = parseInstrumentId(instrument);
		if (!parsed) return undefined;
		return parsed.exchange === 'KRAKEN' || parsed.symbol.includes('/') ? 'crypto' : 'us_equity';
	});
	const hoveredCandle = $derived(
		hoveredCandleIndex !== null && hoveredCandleIndex >= 0 && hoveredCandleIndex < candles.length
			? candles[hoveredCandleIndex]
			: null
	);
	const latestCandle = $derived(candles.length > 0 ? candles[candles.length - 1] : null);
	const legendCandle = $derived(hoveredCandle ?? latestCandle);
	const lastPriceLabel = $derived(
		latestCandle ? formatPrice(latestCandle.close, priceDecimals, effectiveAssetClass) : ''
	);
	const countdownLabel = $derived(
		showCountdown && latestCandle
			? formatCandleCountdown(timeframe, nowMs, latestCandle.openTime)
			: ''
	);

	let previousInstrument: string | undefined;
	let previousTimeframe: Timeframe | undefined;
	let hasInitializedCandles = false;

	let rsiHeightInitialized = false;
	$effect(() => {
		if (rsiHeightInitialized) return;
		rsiHeightInitialized = true;
		const fraction =
			rsiPaneHeight !== undefined ? clampRsiPaneHeight(rsiPaneHeight) : loadRsiPaneHeight();
		rsiHeightPercent = fraction * 100;
		controller.setRsiHeightFraction(fraction);
	});

	let priceScaleInitialized = false;
	$effect(initializePriceScalePreferences);
	function initializePriceScalePreferences() {
		if (priceScaleInitialized) return;
		priceScaleInitialized = true;
		const saved = priceScalePreferences ?? loadPriceScalePreferences();
		controller.setAutoFit(saved.autoFit);
		controller.setPriceScaleMode(saved.mode);
		autoFit = saved.autoFit;
		priceScaleMode = saved.mode;
	}

	$effect(syncCandles);
	function syncCandles() {
		const nextCandles = candles;
		const nextInstrument = instrument;
		const nextTimeframe = timeframe;

		if (
			previousInstrument === undefined ||
			previousInstrument !== nextInstrument ||
			!hasInitializedCandles
		) {
			controller.setCandles(nextCandles);
			hoveredCandleIndex = null;
		} else if (previousTimeframe !== nextTimeframe) {
			controller.switchCandlesForTimeframe(nextCandles, nextTimeframe);
			hoveredCandleIndex = null;
		} else {
			controller.updateCandlesLive(nextCandles);
		}

		previousInstrument = nextInstrument;
		previousTimeframe = nextTimeframe;
		hasInitializedCandles = nextCandles.length > 0;
	}

	$effect(startClock);
	function startClock() {
		controller.setShowCountdown(showCountdown);
		if (!showCountdown) return;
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
		controller.setAssetClass(effectiveAssetClass);
	}

	$effect(syncTimeframe);
	function syncTimeframe() {
		controller.setTimeframe(timeframe);
	}

	$effect(syncTimezone);
	function syncTimezone() {
		controller.setTimezone(timezone);
	}

	$effect(() => {
		if (!providedEditing) editing.replace(instrument, drawings);
	});
	$effect(() => {
		if (selectedDrawingId !== undefined) editing.select(selectedDrawingId);
	});
	let syncingEditing = false;
	$effect(() =>
		editing.subscribe((state) => {
			syncingEditing = true;
			controller.setDefaultFibonacciStyle(state.defaultFibonacciStyle);
			controller.setDefaultRayStyle(state.defaultRayStyle);
			controller.setDefaultRectangleStyle(defaultRectangleStyle ?? state.defaultRectangleStyle);
			controller.setDrawings(state.drawings, state.identityReplacement);
			controller.setSelectedDrawingId(state.selectedDrawingId);
			syncingEditing = false;
		})
	);

	$effect(() => controller.setMagnetMode(magnetMode));
	$effect(() => {
		const locked = lockAllDrawings;
		untrack(() => {
			controller.setLockAllDrawings(locked);
			editing.setLockAllDrawings(locked);
		});
	});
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
				const nextPrefs = {
					autoFit: priceScale.autoFit,
					mode: priceScale.mode
				};
				if (onPriceScaleChange) {
					onPriceScaleChange(nextPrefs);
				} else if (priceScalePreferences === undefined) {
					savePriceScalePreferences(nextPrefs);
				}
			}
		};

		const syncDrawingOverlays = (state: ChartRenderState) => {
			const { layout } = state;
			if (plotBounds.width !== layout.plotWidth || plotBounds.height !== layout.plotHeight) {
				plotBounds = { width: layout.plotWidth, height: layout.plotHeight };
			}

			const selectedId = state.selectedDrawingId;
			if (!syncingEditing && get(editing).selectedDrawingId !== selectedId)
				editing.select(selectedId);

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
					renderChart(ctx, controller.getRenderState(), chartTheme);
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
			onCreateDrawing: (draft) => {
				void editing.create(draft);
			},
			onActiveToolChange: (tool) => onActiveToolChange?.(tool),
			onSelectedDrawingChange: (id) => {
				editing.select(id);
				onSelectedDrawingChange?.(id);
			},
			onUpdateDrawingPoints: (id, points) => {
				void editing.commitPoints(id, points);
			},
			onDeleteDrawing: (id) => handleDeleteDrawing(id),
			onOpenSettings: (id) => handleOpenSettings(id),
			onCopyDrawing: () => editing.copySelected(),
			onPasteDrawing: () => {
				if (!editing.canPaste()) return false;
				void editing.paste(translateCopiedDrawing).then((id) => {
					if (id !== null) onSelectedDrawingChange?.(id);
				});
				return true;
			}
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
			editing.flush();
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
		const fraction = rsiHeightPercent / 100;
		controller.setRsiHeightFraction(fraction);
		if (onRsiPaneHeightChange) {
			onRsiPaneHeightChange(fraction);
		} else if (rsiPaneHeight === undefined) {
			saveRsiPaneHeight(fraction);
		}
	}

	let dividerDrag: { pointerId: number; y: number; percent: number } | null = null;
	$effect(() => {
		if (!rsi.enabled) {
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
	style:background={containerBackground}
	class="chart-container relative h-full w-full overflow-hidden select-none"
	data-instrument={instrument}
	data-timeframe={timeframe}
	data-price-decimals={priceDecimals ?? ''}
	data-stale={stale ? 'true' : 'false'}
	data-last-price={lastPriceLabel}
	data-countdown={countdownLabel}
	data-drawing-count={$editing.drawings.length}
>
	<OhlcvLegend
		{instrument}
		{timeframe}
		candle={legendCandle}
		{priceDecimals}
		{volumeDecimals}
		assetClass={effectiveAssetClass}
		backdropColor={effectiveTopBg}
		bullishColor={chartAppearance.candles.body.bullish}
		bearishColor={chartAppearance.candles.body.bearish}
	/>
	<canvas
		{@attach captureCanvas}
		data-testid="candlestick-canvas"
		aria-label="{instrument} {timeframe} candlestick chart"
		class="chart-canvas absolute inset-0 block h-full w-full cursor-crosshair touch-none"
	></canvas>

	{#if bollinger.enabled}
		<div
			data-testid="bollinger-readout"
			class="pointer-events-none absolute top-9 left-3 z-10 flex flex-wrap items-center gap-2 text-xs text-[#b2b5be]"
			data-suppress-chart-shortcuts="true"
		>
			<span>Bollinger Bands ({bollinger.length}, {bollinger.multiplier})</span>
			<span class="text-[#4285f4]">
				Upper {bollingerValue
					? formatPrice(bollingerValue.upper, priceDecimals, effectiveAssetClass)
					: '—'}
			</span>
			<span class="text-[#f5b942]">
				Middle {bollingerValue
					? formatPrice(bollingerValue.middle, priceDecimals, effectiveAssetClass)
					: '—'}
			</span>
			<span class="text-[#4285f4]">
				Lower {bollingerValue
					? formatPrice(bollingerValue.lower, priceDecimals, effectiveAssetClass)
					: '—'}
			</span>
			{#if !bollingerValue}<span>Insufficient history</span>{/if}
			<button
				type="button"
				aria-label="Bollinger Bands settings"
				title="Bollinger Bands settings"
				aria-haspopup="dialog"
				class="pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded text-[#787b86] transition-colors hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
				onclick={() => {
					handleCloseSettings();
					rsiSettingsOpen = false;
					bollingerSettingsOpen = true;
				}}
			>
				<SettingsGearIcon />
			</button>
		</div>
	{/if}
	{#if bollinger.enabled && bollingerSettingsOpen}
		<BollingerSettingsModal
			length={bollinger.length}
			multiplier={bollinger.multiplier}
			onLengthChange={(length: number) => onBollingerLengthChange?.(length)}
			onMultiplierChange={(multiplier: number) => onBollingerMultiplierChange?.(multiplier)}
			onReset={onBollingerReset}
			onClose={() => {
				bollingerSettingsOpen = false;
			}}
		/>
	{/if}
	{#if rsi.enabled}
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
			RSI ({rsi.length}) {rsiReadout}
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
				<SettingsGearIcon />
			</button>
			{#if rsiInsufficient}<span>Insufficient history</span>{/if}
		</div>
	{/if}

	{#if selectedRectangle && selectedGeometry && plotBounds.width > 0 && plotBounds.height > 0}
		<RectangleFloatingToolbar
			locked={lockAllDrawings || selectedRectangle.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(selectedRectangle.id)}
			drawing={selectedRectangle}
			geometry={selectedGeometry}
			plotWidth={plotBounds.width}
			plotHeight={plotBounds.height}
			onPreviewStyle={(style: RectangleStyle, deferSave?: boolean) => {
				if (selectedRectangle) {
					editing.previewStyle(selectedRectangle.id, style, deferSave);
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
					handleDeleteDrawing(id);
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
			locked={lockAllDrawings || selectedFibonacci.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(selectedFibonacci.id)}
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
					handleDeleteDrawing(id);
				}
			}}
		/>
	{/if}

	{#if rsi.enabled && rsiSettingsOpen}
		<RsiSettingsModal
			length={rsi.length}
			swingStrength={rsi.swingStrength}
			maxPatternSpan={rsi.maxPatternSpan}
			divergenceEnabled={rsi.divergenceEnabled}
			failureSwingsEnabled={rsi.failureSwingsEnabled}
			onSwingStrengthChange={onRsiSwingStrengthChange}
			onMaxPatternSpanChange={onRsiMaxPatternSpanChange}
			onDivergenceToggle={onRsiDivergenceToggle}
			onFailureSwingsToggle={onRsiFailureSwingsToggle}
			thresholds={rsi.thresholds}
			onThresholdsChange={onRsiThresholdsChange}
			appearance={rsi.appearance}
			onAppearanceChange={onRsiAppearanceChange}
			onLengthChange={(length: number) => onRsiLengthChange?.(length)}
			onReset={onRsiReset}
			onClose={() => {
				rsiSettingsOpen = false;
			}}
		/>
	{/if}

	{#if selectedRay && selectedGeometry && plotBounds.width > 0 && plotBounds.height > 0}
		<RayFloatingToolbar
			locked={lockAllDrawings || selectedRay.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(selectedRay.id)}
			geometry={selectedGeometry}
			plotWidth={plotBounds.width}
			plotHeight={plotBounds.height}
			onOpenSettings={() => {
				if (selectedRay) handleOpenSettings(selectedRay.id);
			}}
			onDelete={() => {
				if (selectedRay) handleDeleteDrawing(selectedRay.id);
			}}
		/>
	{/if}

	{#if settingsRay}
		<RaySettingsModal
			locked={lockAllDrawings || settingsRay.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(settingsRay.id)}
			drawing={settingsRay}
			{timezone}
			{priceDecimals}
			identityReplacement={$editing.identityReplacement}
			{templateCollection}
			onApplyTemplate={(template: DrawingTemplate<'ray'>) => {
				if (settingsRay) void editing.applyTemplate(settingsRay.id, template);
			}}
			onPreviewStyle={(style: RayStyle, deferSave?: boolean) => {
				if (settingsRay) editing.previewStyle(settingsRay.id, style, deferSave);
			}}
			onCommitStyle={(style: RayStyle) => {
				if (settingsRay) handleCommitDrawingStyle(settingsRay.id, style);
			}}
			onCommitPoints={(points: Drawing['points']) => {
				if (settingsRay) handleCommitDrawingPoints(settingsRay.id, points);
			}}
			onClose={handleCloseSettings}
		/>
	{/if}

	{#if settingsFibonacci}
		<FibonacciSettingsModal
			locked={lockAllDrawings || settingsFibonacci.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(settingsFibonacci.id)}
			drawing={settingsFibonacci}
			{templateCollection}
			onApplyTemplate={(template: DrawingTemplate<'fibonacci_retracement'>) => {
				if (settingsFibonacci) void editing.applyTemplate(settingsFibonacci.id, template);
			}}
			identityReplacement={$editing.identityReplacement}
			{timezone}
			{priceDecimals}
			onPreviewStyle={(style: FibonacciRetracementStyle, deferSave?: boolean) => {
				if (settingsFibonacci) editing.previewStyle(settingsFibonacci.id, style, deferSave);
			}}
			onCommitStyle={(style: FibonacciRetracementStyle) => {
				if (settingsFibonacci) handleCommitDrawingStyle(settingsFibonacci.id, style);
			}}
			onCommitPoints={(points: Drawing['points']) => {
				if (settingsFibonacci) handleCommitDrawingPoints(settingsFibonacci.id, points);
			}}
			onClose={handleCloseSettings}
		/>
	{/if}

	{#if settingsRectangle}
		<RectangleSettingsModal
			locked={lockAllDrawings || settingsRectangle.locked}
			{lockAllDrawings}
			onToggleLock={() => void editing.toggleLock(settingsRectangle.id)}
			drawing={settingsRectangle}
			{templateCollection}
			onApplyTemplate={(template: DrawingTemplate<'rectangle'>) => {
				if (settingsRectangle) void editing.applyTemplate(settingsRectangle.id, template);
			}}
			identityReplacement={$editing.identityReplacement}
			{timezone}
			{priceDecimals}
			onPreviewStyle={(style: RectangleStyle, deferSave?: boolean) => {
				if (settingsRectangle) {
					editing.previewStyle(settingsRectangle.id, style, deferSave);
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
		style:background-color={effectiveBottomBg}
		class="price-scale-controls absolute right-0 bottom-0 z-10 flex h-[28px] min-w-[76px] items-center justify-center gap-1 border-t border-l border-[#2a2e39] px-1"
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
