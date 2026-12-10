<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		saveDefaultDrawingStyle,
		loadRsiPreferences,
		saveRsiPreferences
	} from '#lib/chart/preferences.ts';
	import { isValidRsiLength } from '#lib/chart/rsi.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import ConnectionStatusBadge from '#lib/components/ConnectionStatusBadge.svelte';
	import DrawingToolbar from '#lib/components/DrawingToolbar.svelte';
	import PairSwitcher from '#lib/components/PairSwitcher.svelte';
	import TimeframeSelector from '#lib/components/TimeframeSelector.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import {
		getKrakenWsInterval,
		mergeLiveCandleUpdate,
		type LiveOhlcUpdate,
		type MonthlyRollupTracker
	} from '#lib/live/formingCandle.ts';
	import { createKrakenLiveClient, type KrakenLiveClient } from '#lib/live/krakenWs.ts';
	import {
		applyDrawingUpdate,
		type Drawing,
		type DrawingsResponse,
		type DrawingTool,
		type DrawingDraft,
		type UpdateDrawingInput
	} from '#lib/types/drawings.ts';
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
	let rsiEnabled = $state(false);
	let rsiLength = $state(14);
	let rsiLengthInput = $state('14');
	let rsiLengthError = $state('');
	let indicatorsOpen = $state(false);

	onMount(() => {
		const saved = loadRsiPreferences();
		rsiEnabled = saved.enabled;
		rsiLength = saved.length;
		rsiLengthInput = String(saved.length);
	});

	function toggleRsi(): void {
		rsiEnabled = !rsiEnabled;
		saveRsiPreferences({ enabled: rsiEnabled, length: rsiLength });
	}

	function applyRsiLength(event: SubmitEvent): void {
		event.preventDefault();
		const length = Number(rsiLengthInput);
		if (!rsiLengthInput.trim() || !isValidRsiLength(length)) {
			rsiLengthError = 'Enter a whole number from 1 to 500.';
			return;
		}
		rsiLengthError = '';
		rsiLength = length;
		saveRsiPreferences({ enabled: rsiEnabled, length });
	}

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
	let clientDrawings = $state<{ pair: string; drawings: Drawing[] } | null>(null);
	let selectedDrawingId = $state<string | null>(null);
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
	const activeDrawings = $derived(
		clientDrawings && clientDrawings.pair === loadedPair
			? clientDrawings.drawings
			: loadedPair === data.pair
				? (data.drawings ?? [])
				: []
	);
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

		try {
			const query = new URLSearchParams({
				pair: formatPairForUrl(pair),
				tf: timeframe
			});
			const candlesPromise = fetch(`/api/candles?${query.toString()}`, {
				signal: controller.signal
			});
			const drawingsPromise =
				mode === 'pair'
					? fetch(
							`/api/drawings?${new URLSearchParams({ pair: formatPairForUrl(pair) }).toString()}`,
							{ signal: controller.signal }
						).catch(() => null)
					: Promise.resolve(null);

			const [response, drawingsResponse] = await Promise.all([candlesPromise, drawingsPromise]);

			if (requestId !== activeRequestId) return;

			const payload = (await response.json()) as Partial<CandlesResponse> & { error?: string };
			if (!response.ok || !Array.isArray(payload.candles)) {
				throw new Error(payload.error ?? `Unable to load ${pair} (${timeframe})`);
			}

			const resolvedPair = payload.pair ?? pair;
			if (mode === 'pair') {
				let nextDrawings: Drawing[] = [];
				if (drawingsResponse && drawingsResponse.ok) {
					try {
						const drawingsPayload = (await drawingsResponse.json()) as Partial<DrawingsResponse>;
						if (Array.isArray(drawingsPayload.drawings)) {
							nextDrawings = drawingsPayload.drawings;
						}
					} catch {
						nextDrawings = [];
					}
				}
				clientDrawings = { pair: resolvedPair, drawings: nextDrawings };
				selectedDrawingId = null;
				activeTool = 'pointer';
			}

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

	async function handleCreateDrawing(draft: DrawingDraft): Promise<void> {
		const targetPair = loadedPair;
		const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const now = Date.now();
		const optimistic: Drawing = {
			id: tempId,
			pair: targetPair,
			...draft,
			createdAt: now,
			updatedAt: now
		};

		clientDrawings = {
			pair: targetPair,
			drawings: [...activeDrawings, optimistic]
		};

		try {
			const response = await fetch('/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					pair: targetPair,
					type: draft.type,
					points: draft.points,
					style: draft.style
				})
			});
			if (!response.ok) {
				throw new Error(`Failed to persist drawing (${response.status})`);
			}
			const created = (await response.json()) as Drawing;
			if (clientDrawings?.pair === targetPair) {
				clientDrawings = {
					pair: targetPair,
					drawings: clientDrawings.drawings.map((d) => (d.id === tempId ? created : d))
				};
				if (selectedDrawingId === tempId) {
					selectedDrawingId = created.id;
				}
			}
		} catch {
			if (clientDrawings?.pair === targetPair) {
				clientDrawings = {
					pair: targetPair,
					drawings: clientDrawings.drawings.filter((d) => d.id !== tempId)
				};
				if (selectedDrawingId === tempId) {
					selectedDrawingId = null;
				}
			}
		}
	}

	async function patchDrawing(drawingId: string, patch: UpdateDrawingInput): Promise<void> {
		const targetPair = loadedPair;
		const currentList = activeDrawings;
		const previous = currentList.find((d) => d.id === drawingId);
		if (!previous) return;

		clientDrawings = {
			pair: targetPair,
			drawings: currentList.map((d) =>
				d.id === drawingId
					? {
							...applyDrawingUpdate(d, patch),
							updatedAt: Date.now()
						}
					: d
			)
		};

		try {
			const response = await fetch(`/api/drawings/${encodeURIComponent(drawingId)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(patch)
			});
			if (!response.ok) {
				throw new Error(`Failed to update drawing (${response.status})`);
			}
			const updated = (await response.json()) as Drawing;
			if (clientDrawings?.pair === targetPair) {
				clientDrawings = {
					pair: targetPair,
					drawings: clientDrawings.drawings.map((d) => (d.id === drawingId ? updated : d))
				};
			}
		} catch {
			if (clientDrawings?.pair === targetPair) {
				clientDrawings = {
					pair: targetPair,
					drawings: clientDrawings.drawings.map((d) => (d.id === drawingId ? previous : d))
				};
			}
		}
	}

	async function handleUpdateDrawingPoints(
		drawingId: string,
		points: Drawing['points']
	): Promise<void> {
		await patchDrawing(drawingId, { points });
	}

	async function handleUpdateDrawingStyle(
		drawingId: string,
		style: Drawing['style']
	): Promise<void> {
		const drawing = activeDrawings.find((drawing) => drawing.id === drawingId);
		if (drawing) saveDefaultDrawingStyle(drawing, style);
		await patchDrawing(drawingId, { style });
	}

	async function handleDeleteDrawing(drawingId: string): Promise<void> {
		const targetPair = loadedPair;
		const currentList = activeDrawings;
		const previousIndex = currentList.findIndex((d) => d.id === drawingId);
		if (previousIndex < 0) return;
		const previous = currentList[previousIndex];

		clientDrawings = {
			pair: targetPair,
			drawings: currentList.filter((d) => d.id !== drawingId)
		};
		if (selectedDrawingId === drawingId) {
			selectedDrawingId = null;
		}

		try {
			const response = await fetch(`/api/drawings/${encodeURIComponent(drawingId)}`, {
				method: 'DELETE'
			});
			if (!response.ok && response.status !== 404) {
				throw new Error(`Failed to delete drawing (${response.status})`);
			}
		} catch {
			if (clientDrawings?.pair === targetPair) {
				const restored = clientDrawings.drawings.slice();
				restored.splice(Math.min(previousIndex, restored.length), 0, previous);
				clientDrawings = {
					pair: targetPair,
					drawings: restored
				};
			}
		}
	}
</script>

<div class="flex h-full w-full flex-col bg-[#131722] text-[#d1d4dc]">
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
			<div class="relative">
				<button
					type="button"
					aria-expanded={indicatorsOpen}
					aria-controls="indicator-settings"
					class="rounded px-2 py-1 text-xs hover:bg-[#2a2e39]"
					onclick={() => {
						indicatorsOpen = !indicatorsOpen;
					}}
				>
					Indicators
				</button>
				{#if indicatorsOpen}
					<div
						id="indicator-settings"
						class="absolute top-full left-0 z-30 mt-2 w-64 rounded border border-[#2a2e39] bg-[#1e222d] p-3 shadow-lg"
					>
						<label class="flex items-center gap-2">
							<input type="checkbox" checked={rsiEnabled} onchange={toggleRsi} /> RSI
						</label>
						<form onsubmit={applyRsiLength} class="mt-3 space-y-2">
							<label for="rsi-length" class="block text-xs">RSI length</label>
							<div class="flex gap-2">
								<input
									id="rsi-length"
									type="text"
									inputmode="numeric"
									bind:value={rsiLengthInput}
									aria-invalid={rsiLengthError ? 'true' : undefined}
									aria-describedby="rsi-length-help"
									class="min-w-0 flex-1 rounded border border-[#2a2e39] bg-[#131722] px-2 py-1 text-sm"
								/>
								<button type="submit" class="rounded bg-[#2962ff] px-2 py-1 text-xs text-white">
									Apply
								</button>
							</div>
							<p id="rsi-length-help" class="text-xs text-[#b2b5be]">
								{#if rsiLengthError}<span role="alert">{rsiLengthError}</span>{:else}Whole numbers
									from 1 to 500.{/if}
							</p>
						</form>
					</div>
				{/if}
			</div>
			{#if loadingTimeframe !== null}
				<span class="text-xs text-[#787b86]" data-testid="timeframe-loading">Loading…</span>
			{:else if loadingPair}
				<span class="text-xs text-[#787b86]" data-testid="loading-candles">Loading…</span>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			<ConnectionStatusBadge status={headerStatus} error={activeError} />
		</div>
	</header>

	<main class="relative flex min-h-0 flex-1">
		<DrawingToolbar
			{activeTool}
			onSelect={(tool: DrawingTool) => {
				activeTool = tool;
				if (tool !== 'pointer') {
					selectedDrawingId = null;
				}
			}}
		/>
		<div class="relative min-h-0 min-w-0 flex-1">
			{#if activeCandles.length === 0 && activeError}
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
					{rsiEnabled}
					{rsiLength}
					pair={loadedPair}
					timeframe={loadedTimeframe}
					priceDecimals={activePriceDecimals}
					stale={activeStale}
					{timezone}
					drawings={activeDrawings}
					{selectedDrawingId}
					{activeTool}
					onActiveToolChange={(tool: DrawingTool) => {
						activeTool = tool;
					}}
					onSelectedDrawingChange={(id: string | null) => {
						selectedDrawingId = id;
					}}
					onCreateDrawing={handleCreateDrawing}
					onUpdateDrawingPoints={handleUpdateDrawingPoints}
					onUpdateDrawingStyle={handleUpdateDrawingStyle}
					onDeleteDrawing={handleDeleteDrawing}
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
</div>
