<script lang="ts">
	import { createChartAppearanceSettings } from '#lib/chart/appearance.ts';
	import { createIndicatorSettings } from '#lib/indicators/settings.ts';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import ChartSettingsModal from '#lib/components/ChartSettingsModal.svelte';
	import ConnectionStatusBadge from '#lib/components/ConnectionStatusBadge.svelte';
	import DrawingToolbar from '#lib/components/DrawingToolbar.svelte';
	import IndicatorsMenu from '#lib/components/IndicatorsMenu.svelte';
	import PairSwitcher from '#lib/components/PairSwitcher.svelte';
	import SettingsGearIcon from '#lib/components/SettingsGearIcon.svelte';
	import TimeframeSelector from '#lib/components/TimeframeSelector.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import {
		getKrakenWsInterval,
		mergeLiveCandleUpdate,
		type LiveOhlcUpdate,
		type MonthlyRollupTracker
	} from '#lib/live/formingCandle.ts';
	import { createKrakenLiveClient, type KrakenLiveClient } from '#lib/live/krakenWs.ts';
	import type { DrawingTool } from '#lib/types/drawings.ts';
	import { createDrawingEditing } from '#lib/drawings/editing.ts';
	import { createHttpDrawingPersistence } from '#lib/drawings/http.ts';
	import type {
		Candle,
		CandlesResponse,
		ConnectionStatus,
		Pair,
		PairsResponse,
		Timeframe
	} from '#lib/types/market.ts';
	import { formatPairForUrl, syncChartUrlInBrowser } from '#lib/url/chartQuery.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let timezone: TimezoneMode = $state('local');
	let chartSettingsOpen = $state(false);
	const settings = createIndicatorSettings();
	const chartAppearance = createChartAppearanceSettings();

	onMount(() => {
		settings.restore();
		chartAppearance.restore();
	});

	interface ClientChartState {
		selectedPair: string;
		loadedPair: string;
		selectedTimeframe: Timeframe;
		loadedTimeframe: Timeframe;
		candles: Candle[];
		stale: boolean;
		error: string | null;
		priceDecimals: number | undefined;
	}

	let clientState = $state<ClientChartState | null>(null);
	let clientPairs = $state<{ pairs: Pair[]; stale: boolean } | null>(null);
	const drawingPersistence = createHttpDrawingPersistence();
	const editing = createDrawingEditing(initialDrawings());
	function initialDrawings() {
		return { pair: data.pair, drawings: data.drawings ?? [], persistence: drawingPersistence };
	}
	let activeTool = $state<DrawingTool>('pointer');
	let loadingPairs = $state(false);
	let loadingTimeframe = $state<Timeframe | null>(null);
	let loadingPair = $state(false);

	const selectedPair = $derived(clientState?.selectedPair ?? data.pair);
	const loadedPair = $derived(clientState?.loadedPair ?? data.pair);
	const selectedTimeframe = $derived(clientState?.selectedTimeframe ?? data.timeframe);
	const loadedTimeframe = $derived(clientState?.loadedTimeframe ?? data.timeframe);
	const activeCandles = $derived(clientState?.candles ?? data.candles);
	const activeStale = $derived(clientState?.stale ?? data.stale);
	const activeError = $derived(clientState?.error ?? data.error);
	const activePriceDecimals = $derived(
		clientState ? clientState.priceDecimals : data.priceDecimals
	);
	const activePairs = $derived(clientPairs?.pairs ?? data.pairs);
	const activePairsStale = $derived(clientPairs?.stale ?? data.pairsStale);

	const loadedWsPair = $derived(
		activePairs.find((p) => p.displayName === loadedPair)?.wsSymbol ?? loadedPair
	);

	let wsStatus = $state<ConnectionStatus>('reconnecting');
	const headerStatus = $derived<ConnectionStatus>(activeStale ? 'stale' : wsStatus);

	let activeRequestId = 0;
	let activeAbortController: AbortController | null = null;
	let liveClient: KrakenLiveClient | null = null;
	let monthlyTracker: MonthlyRollupTracker | null = null;

	function handleLiveUpdates(updates: LiveOhlcUpdate[]): void {
		const targetPair = loadedWsPair;
		const targetLoadedPair = loadedPair;
		const targetTimeframe = loadedTimeframe;
		const expectedInterval = getKrakenWsInterval(targetTimeframe);

		let nextCandles = activeCandles;
		let nextTracker = monthlyTracker;
		let anyChanged = false;

		for (const update of updates) {
			if (update.pair !== targetPair || update.intervalMinutes !== expectedInterval) {
				continue;
			}
			const merged = mergeLiveCandleUpdate(nextCandles, targetTimeframe, update, nextTracker);
			if (merged.changed) {
				nextCandles = merged.candles;
				nextTracker = merged.monthlyTracker;
				anyChanged = true;
			}
		}

		if (anyChanged) {
			monthlyTracker = nextTracker;
			clientState = {
				selectedPair,
				loadedPair: targetLoadedPair,
				selectedTimeframe,
				loadedTimeframe: targetTimeframe,
				candles: nextCandles,
				stale: activeStale,
				error: activeError,
				priceDecimals: activePriceDecimals
			};
		}
	}

	function syncUrl(pair: string, timeframe: Timeframe): void {
		void syncChartUrlInBrowser({ pair, timeframe }, (nextUrl) => {
			const queryIndex = nextUrl.indexOf('?');
			const query = queryIndex >= 0 ? nextUrl.slice(queryIndex) : '';
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- query string appended to resolved root path
			return goto(`${resolve('/')}${query}`, {
				shallow: true,
				replace: true
			});
		});
	}

	onMount(() => {
		syncUrl(selectedPair, selectedTimeframe);
		liveClient = createKrakenLiveClient({
			onUpdate: handleLiveUpdates,
			onStatusChange: (status) => {
				wsStatus = status;
			}
		});
		liveClient.connect(loadedWsPair, loadedTimeframe);

		return () => {
			activeAbortController?.abort();
			liveClient?.disconnect();
			liveClient = null;
		};
	});

	$effect(() => {
		const wsPair = loadedWsPair;
		const tf = loadedTimeframe;
		monthlyTracker = null;
		liveClient?.subscribe(wsPair, tf);
	});

	async function ensurePairsLoaded(): Promise<void> {
		if (activePairs.length > 0 || loadingPairs) return;
		loadingPairs = true;
		try {
			const response = await fetch('/api/pairs');
			if (!response.ok) return;
			const payload = (await response.json()) as PairsResponse;
			clientPairs = {
				pairs: payload.pairs,
				stale: payload.stale
			};
			const match = payload.pairs.find((p) => p.displayName === loadedPair);
			if (match && activePriceDecimals === undefined) {
				clientState = {
					selectedPair,
					loadedPair,
					selectedTimeframe,
					loadedTimeframe,
					candles: activeCandles,
					stale: activeStale,
					error: activeError,
					priceDecimals: match.priceDecimals
				};
			}
		} catch {
			clientPairs = {
				pairs: activePairs,
				stale: true
			};
		} finally {
			loadingPairs = false;
		}
	}

	async function loadCandles(options: {
		pair: string;
		timeframe: Timeframe;
		priceDecimals: number | undefined;
		mode: 'pair' | 'timeframe';
	}): Promise<void> {
		const { pair, timeframe, priceDecimals, mode } = options;
		const requestId = ++activeRequestId;
		activeAbortController?.abort();
		const controller = new AbortController();
		activeAbortController = controller;

		loadingPair = mode === 'pair';
		loadingTimeframe = mode === 'timeframe' ? timeframe : null;
		clientState = {
			selectedPair: pair,
			loadedPair,
			selectedTimeframe: timeframe,
			loadedTimeframe,
			candles: activeCandles,
			stale: activeStale,
			error: mode === 'pair' ? null : activeError,
			priceDecimals: activePriceDecimals
		};
		syncUrl(pair, timeframe);
		const drawingsPromise = mode === 'pair' ? editing.loadPair(pair) : Promise.resolve();
		if (mode === 'pair') activeTool = 'pointer';

		try {
			const query = new URLSearchParams({
				pair: formatPairForUrl(pair),
				tf: timeframe
			});
			const candlesPromise = fetch(`/api/candles?${query.toString()}`, {
				signal: controller.signal
			});
			const [response] = await Promise.all([candlesPromise, drawingsPromise]);

			if (requestId !== activeRequestId) return;

			const payload = (await response.json()) as Partial<CandlesResponse> & { error?: string };
			if (!response.ok || !Array.isArray(payload.candles)) {
				throw new Error(payload.error ?? `Unable to load ${pair} (${timeframe})`);
			}

			const resolvedPair = payload.pair ?? pair;

			monthlyTracker = null;
			clientState = {
				selectedPair: resolvedPair,
				loadedPair: resolvedPair,
				selectedTimeframe: timeframe,
				loadedTimeframe: payload.timeframe ?? timeframe,
				candles: payload.candles,
				stale: Boolean(payload.stale),
				error: payload.error ?? null,
				priceDecimals
			};
		} catch (err) {
			if (requestId !== activeRequestId) return;
			if (err instanceof DOMException && err.name === 'AbortError') return;
			const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
			clientState =
				mode === 'pair'
					? {
							selectedPair: pair,
							loadedPair: pair,
							selectedTimeframe: timeframe,
							loadedTimeframe: timeframe,
							candles: [],
							stale: true,
							error: message,
							priceDecimals
						}
					: {
							selectedPair: pair,
							loadedPair,
							selectedTimeframe: timeframe,
							loadedTimeframe,
							candles: activeCandles,
							stale: true,
							error: message,
							priceDecimals: activePriceDecimals
						};
		} finally {
			if (requestId === activeRequestId) {
				if (mode === 'pair') {
					loadingPair = false;
				} else {
					loadingTimeframe = null;
				}
			}
		}
	}

	async function handleTimeframeSelect(nextTimeframe: Timeframe): Promise<void> {
		if (nextTimeframe === selectedTimeframe && loadingTimeframe === null && !loadingPair) {
			return;
		}
		const targetDecimals =
			activePairs.find((p) => p.displayName === selectedPair)?.priceDecimals ?? activePriceDecimals;
		await loadCandles({
			pair: selectedPair,
			timeframe: nextTimeframe,
			priceDecimals: targetDecimals,
			mode: 'timeframe'
		});
	}

	async function handleSelectPair(selected: Pair): Promise<void> {
		await loadCandles({
			pair: selected.displayName,
			timeframe: selectedTimeframe,
			priceDecimals: selected.priceDecimals,
			mode: 'pair'
		});
	}
</script>

<div class="relative flex h-full w-full flex-col bg-[#131722] text-[#d1d4dc]">
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#2a2e39] px-3 text-sm"
	>
		<div class="flex items-center gap-3">
			<PairSwitcher
				activePair={selectedPair}
				pairs={activePairs}
				loading={loadingPairs}
				stale={activePairsStale}
				onSelect={handleSelectPair}
				onOpen={ensurePairsLoaded}
			/>
			<TimeframeSelector timeframe={selectedTimeframe} onSelect={handleTimeframeSelect} />
			<IndicatorsMenu
				rsiEnabled={$settings.rsi.enabled}
				rsiLength={$settings.rsi.length}
				bollingerEnabled={$settings.bollinger.enabled}
				bollingerLength={$settings.bollinger.length}
				bollingerMultiplier={$settings.bollinger.multiplier}
				onToggleRsi={settings.toggleRsi}
				onToggleBollinger={settings.toggleBollinger}
			/>
			{#if loadingTimeframe !== null}
				<span class="text-xs text-[#787b86]" data-testid="timeframe-loading">Loading…</span>
			{:else if loadingPair}
				<span class="text-xs text-[#787b86]" data-testid="loading-candles">Loading…</span>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			<button
				type="button"
				data-testid="chart-settings-btn"
				aria-label="Chart Settings"
				title="Chart Settings"
				aria-haspopup="dialog"
				aria-expanded={chartSettingsOpen}
				onclick={() => {
					chartSettingsOpen = !chartSettingsOpen;
				}}
				class="inline-flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:border-[#2962ff] focus-visible:outline-none {chartSettingsOpen
					? 'border-[#2962ff] bg-[#2a2e39] text-white'
					: 'border-[#2a2e39] bg-[#1e222d] text-[#d1d4dc] hover:border-[#363a45] hover:bg-[#2a2e39] hover:text-white'}"
			>
				<SettingsGearIcon />
			</button>
			<ConnectionStatusBadge status={headerStatus} error={activeError} />
		</div>
	</header>

	<main class="relative flex min-h-0 flex-1">
		{#if $editing.creationError || $editing.updateError || $editing.deletionError}
			<div
				role="alert"
				data-testid={$editing.creationError
					? 'drawing-creation-error'
					: $editing.deletionError
						? 'drawing-deletion-error'
						: 'drawing-update-error'}
				class="absolute bottom-4 left-1/2 z-60 -translate-x-1/2 rounded border border-[#f23645] bg-[#1e222d] px-4 py-2 text-sm text-white"
			>
				{$editing.creationError ?? $editing.deletionError ?? $editing.updateError}
			</div>
		{/if}
		<DrawingToolbar
			{activeTool}
			onSelect={(tool: DrawingTool) => {
				activeTool = tool;
				if (tool !== 'pointer') {
					editing.select(null);
				}
			}}
		/>
		<div class="relative min-h-0 min-w-0 flex-1">
			{#if loadingPair}
				<div
					class="flex h-full w-full items-center justify-center text-sm text-[#787b86]"
					role="status"
				>
					Loading {selectedPair}…
				</div>
			{:else if activeCandles.length === 0 && activeError}
				<div class="flex h-full w-full items-center justify-center p-6 text-center">
					<div class="max-w-md rounded border border-[#2a2e39] bg-[#1e222d] p-4">
						<p class="font-medium text-white">
							Unable to load {selectedPair} ({selectedTimeframe})
						</p>
						<p class="mt-1 text-xs text-[#787b86]">{activeError}</p>
					</div>
				</div>
			{:else}
				<CandlestickChart
					candles={activeCandles}
					chartAppearance={$chartAppearance}
					indicatorSettings={$settings}
					onBollingerLengthChange={settings.setBollingerLength}
					onBollingerMultiplierChange={settings.setBollingerMultiplier}
					onBollingerReset={settings.resetBollinger}
					onRsiLengthChange={settings.setRsiLength}
					onRsiSwingStrengthChange={settings.setRsiSwingStrength}
					onRsiMaxPatternSpanChange={settings.setRsiMaxPatternSpan}
					onRsiDivergenceToggle={settings.toggleRsiDivergence}
					onRsiFailureSwingsToggle={settings.toggleRsiFailureSwings}
					onRsiThresholdsChange={settings.setRsiThresholds}
					onRsiAppearanceChange={settings.setRsiAppearance}
					onRsiReset={settings.resetRsi}
					pair={loadedPair}
					timeframe={loadedTimeframe}
					priceDecimals={activePriceDecimals}
					stale={activeStale}
					{timezone}
					{editing}
					{activeTool}
					onActiveToolChange={(tool: DrawingTool) => {
						activeTool = tool;
					}}
				/>
			{/if}
		</div>
	</main>

	<footer
		class="flex h-8 shrink-0 items-center justify-between border-t border-[#2a2e39] px-3 text-xs"
		data-testid="chart-bottom-bar"
	>
		<div class="flex items-center gap-2">
			<TimezoneToggle bind:value={timezone} />
		</div>
	</footer>

	{#if chartSettingsOpen}
		<ChartSettingsModal
			appearance={$chartAppearance}
			onBackgroundModeChange={chartAppearance.setBackgroundMode}
			onSolidColorChange={chartAppearance.setSolidColor}
			onGradientTopColorChange={chartAppearance.setGradientTopColor}
			onGradientBottomColorChange={chartAppearance.setGradientBottomColor}
			onGridModeChange={chartAppearance.setGridMode}
			onVerticalGridColorChange={chartAppearance.setVerticalGridColor}
			onVerticalGridOpacityChange={chartAppearance.setVerticalGridOpacity}
			onHorizontalGridColorChange={chartAppearance.setHorizontalGridColor}
			onHorizontalGridOpacityChange={chartAppearance.setHorizontalGridOpacity}
			onCandlePartEnabledChange={chartAppearance.setCandlePartEnabled}
			onCandlePartColorChange={chartAppearance.setCandlePartColor}
			onReset={chartAppearance.reset}
			onClose={() => {
				chartSettingsOpen = false;
			}}
		/>
	{/if}
</div>
