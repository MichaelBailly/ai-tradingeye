<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import ConnectionStatusBadge from '#lib/components/ConnectionStatusBadge.svelte';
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

	interface ClientChartState {
		pair: string;
		selectedTimeframe: Timeframe;
		loadedTimeframe: Timeframe;
		candles: Candle[];
		stale: boolean;
		error: string | null;
		priceDecimals: number | undefined;
	}

	let clientState = $state<ClientChartState | null>(null);
	let clientPairs = $state<{ pairs: Pair[]; stale: boolean } | null>(null);
	let loadingPairs = $state(false);
	let loadingTimeframe = $state<Timeframe | null>(null);
	let loadingPair = $state(false);

	const activePair = $derived(clientState?.pair ?? data.pair);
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
	const activeWsSymbol = $derived(
		activePairs.find((p) => p.displayName === activePair)?.wsSymbol ?? activePair
	);

	let wsStatus = $state<ConnectionStatus>('reconnecting');
	const headerStatus = $derived<ConnectionStatus>(
		wsStatus === 'live' ? 'live' : activeStale ? 'stale' : wsStatus
	);

	let activeRequestId = 0;
	let activeAbortController: AbortController | null = null;
	let liveClient: KrakenLiveClient | null = null;
	let monthlyTracker: MonthlyRollupTracker | null = null;

	function handleLiveUpdates(updates: LiveOhlcUpdate[]): void {
		const targetSymbol = activeWsSymbol;
		const targetTimeframe = loadedTimeframe;
		const expectedInterval = getKrakenWsInterval(targetTimeframe);

		let nextCandles = activeCandles;
		let nextTracker = monthlyTracker;
		let anyChanged = false;

		for (const update of updates) {
			if (update.pair !== targetSymbol || update.intervalMinutes !== expectedInterval) {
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
				pair: activePair,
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
		syncUrl(activePair, selectedTimeframe);
		liveClient = createKrakenLiveClient({
			onUpdate: handleLiveUpdates,
			onStatusChange: (status) => {
				wsStatus = status;
			}
		});
		liveClient.connect(activeWsSymbol, loadedTimeframe);

		return () => {
			activeAbortController?.abort();
			liveClient?.disconnect();
			liveClient = null;
		};
	});

	$effect(() => {
		const symbol = activeWsSymbol;
		const tf = loadedTimeframe;
		monthlyTracker = null;
		liveClient?.subscribe(symbol, tf);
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
			const match = payload.pairs.find((p) => p.displayName === activePair);
			if (match && activePriceDecimals === undefined) {
				clientState = {
					pair: activePair,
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

	async function handleTimeframeSelect(nextTimeframe: Timeframe): Promise<void> {
		if (nextTimeframe === selectedTimeframe && loadingTimeframe === null && !loadingPair) {
			return;
		}

		const pair = activePair;
		const priceDecimals = activePriceDecimals;
		const requestId = ++activeRequestId;
		activeAbortController?.abort();
		const controller = new AbortController();
		activeAbortController = controller;

		loadingPair = false;
		loadingTimeframe = nextTimeframe;
		clientState = {
			pair,
			selectedTimeframe: nextTimeframe,
			loadedTimeframe,
			candles: activeCandles,
			stale: activeStale,
			error: activeError,
			priceDecimals
		};
		syncUrl(pair, nextTimeframe);

		try {
			const query = new URLSearchParams({
				pair: formatPairForUrl(pair),
				tf: nextTimeframe
			});
			const response = await fetch(`/api/candles?${query.toString()}`, {
				signal: controller.signal
			});

			if (requestId !== activeRequestId) return;

			const payload = (await response.json()) as Partial<CandlesResponse> & { error?: string };
			if (!response.ok || !Array.isArray(payload.candles)) {
				throw new Error(payload.error ?? `Failed to load ${pair} (${nextTimeframe})`);
			}

			monthlyTracker = null;
			clientState = {
				pair: payload.pair ?? pair,
				selectedTimeframe: nextTimeframe,
				loadedTimeframe: payload.timeframe ?? nextTimeframe,
				candles: payload.candles,
				stale: Boolean(payload.stale),
				error: payload.error ?? null,
				priceDecimals
			};
		} catch (err) {
			if (requestId !== activeRequestId) return;
			if (err instanceof DOMException && err.name === 'AbortError') return;
			const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
			clientState = {
				pair,
				selectedTimeframe: nextTimeframe,
				loadedTimeframe,
				candles: activeCandles,
				stale: true,
				error: message,
				priceDecimals
			};
		} finally {
			if (requestId === activeRequestId) {
				loadingTimeframe = null;
			}
		}
	}

	async function handleSelectPair(selected: Pair): Promise<void> {
		const timeframe = selectedTimeframe;
		const requestId = ++activeRequestId;
		activeAbortController?.abort();
		const controller = new AbortController();
		activeAbortController = controller;

		loadingTimeframe = null;
		loadingPair = true;
		clientState = {
			pair: selected.displayName,
			selectedTimeframe: timeframe,
			loadedTimeframe,
			candles: activeCandles,
			stale: activeStale,
			error: null,
			priceDecimals: selected.priceDecimals
		};
		syncUrl(selected.displayName, timeframe);

		try {
			const query = new URLSearchParams({
				pair: formatPairForUrl(selected.displayName),
				tf: timeframe
			});
			const response = await fetch(`/api/candles?${query.toString()}`, {
				signal: controller.signal
			});

			if (requestId !== activeRequestId) return;

			const payload = (await response.json()) as Partial<CandlesResponse> & { error?: string };
			if (!response.ok || !Array.isArray(payload.candles)) {
				clientState = {
					pair: selected.displayName,
					selectedTimeframe: timeframe,
					loadedTimeframe: timeframe,
					candles: [],
					stale: true,
					error: payload.error ?? `Unable to load ${selected.displayName} (${timeframe})`,
					priceDecimals: selected.priceDecimals
				};
				return;
			}

			monthlyTracker = null;
			clientState = {
				pair: payload.pair ?? selected.displayName,
				selectedTimeframe: timeframe,
				loadedTimeframe: payload.timeframe ?? timeframe,
				candles: payload.candles,
				stale: Boolean(payload.stale),
				error: payload.error ?? null,
				priceDecimals: selected.priceDecimals
			};
		} catch (err) {
			if (requestId !== activeRequestId) return;
			if (err instanceof DOMException && err.name === 'AbortError') return;
			const message = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
			clientState = {
				pair: selected.displayName,
				selectedTimeframe: timeframe,
				loadedTimeframe: timeframe,
				candles: [],
				stale: true,
				error: message,
				priceDecimals: selected.priceDecimals
			};
		} finally {
			if (requestId === activeRequestId) {
				loadingPair = false;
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
				{activePair}
				pairs={activePairs}
				loading={loadingPairs}
				stale={activePairsStale}
				onSelect={handleSelectPair}
				onOpen={ensurePairsLoaded}
			/>
			<TimeframeSelector timeframe={selectedTimeframe} onSelect={handleTimeframeSelect} />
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

	<main class="relative min-h-0 flex-1">
		{#if activeCandles.length === 0 && activeError}
			<div class="flex h-full w-full items-center justify-center p-6 text-center">
				<div class="max-w-md rounded border border-[#2a2e39] bg-[#1e222d] p-4">
					<p class="font-medium text-white">
						Unable to load {activePair} ({selectedTimeframe})
					</p>
					<p class="mt-1 text-xs text-[#787b86]">{activeError}</p>
				</div>
			</div>
		{:else}
			<CandlestickChart
				candles={activeCandles}
				pair={activePair}
				timeframe={loadedTimeframe}
				priceDecimals={activePriceDecimals}
				stale={activeStale}
				{timezone}
			/>
		{/if}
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
