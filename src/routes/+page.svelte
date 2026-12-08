<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import TimeframeSelector from '#lib/components/TimeframeSelector.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import type { Candle, CandlesResponse, Timeframe } from '#lib/types/market.ts';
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
	}

	let clientState = $state<ClientChartState | null>(null);
	let loadingTimeframe = $state<Timeframe | null>(null);

	const activePair = $derived(clientState?.pair ?? data.pair);
	const selectedTimeframe = $derived(clientState?.selectedTimeframe ?? data.timeframe);
	const loadedTimeframe = $derived(clientState?.loadedTimeframe ?? data.timeframe);
	const activeCandles = $derived(clientState?.candles ?? data.candles);
	const activeStale = $derived(clientState?.stale ?? data.stale);
	const activeError = $derived(clientState?.error ?? data.error);

	let activeRequestId = 0;
	let activeAbortController: AbortController | null = null;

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
		return () => {
			activeAbortController?.abort();
		};
	});

	async function handleTimeframeSelect(nextTimeframe: Timeframe): Promise<void> {
		if (nextTimeframe === selectedTimeframe && loadingTimeframe === null) {
			return;
		}

		const pair = activePair;
		const requestId = ++activeRequestId;
		activeAbortController?.abort();
		const controller = new AbortController();
		activeAbortController = controller;

		loadingTimeframe = nextTimeframe;
		clientState = {
			pair,
			selectedTimeframe: nextTimeframe,
			loadedTimeframe,
			candles: activeCandles,
			stale: activeStale,
			error: activeError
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

			clientState = {
				pair: payload.pair ?? pair,
				selectedTimeframe: nextTimeframe,
				loadedTimeframe: payload.timeframe ?? nextTimeframe,
				candles: payload.candles,
				stale: Boolean(payload.stale),
				error: payload.error ?? null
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
				error: message
			};
		} finally {
			if (requestId === activeRequestId) {
				loadingTimeframe = null;
			}
		}
	}
</script>

<div class="flex h-full w-full flex-col bg-[#131722] text-[#d1d4dc]">
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#2a2e39] px-3 text-sm"
	>
		<div class="flex items-center gap-3">
			<span class="font-semibold tracking-tight text-white" data-testid="active-pair">
				{activePair}
			</span>
			<TimeframeSelector timeframe={selectedTimeframe} onSelect={handleTimeframeSelect} />
			{#if loadingTimeframe !== null}
				<span class="text-xs text-[#787b86]" data-testid="timeframe-loading">Loading…</span>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			{#if activeStale}
				<span
					class="inline-flex items-center gap-1.5 rounded bg-amber-500/15 px-2 py-0.5 text-amber-300"
					data-testid="stale-indicator"
					title={activeError ?? 'Serving cached SQLite data'}
				>
					<span class="h-1.5 w-1.5 rounded-full bg-amber-400"></span>
					Stale cache
				</span>
			{:else}
				<span class="inline-flex items-center gap-1.5 text-[#787b86]">
					<span class="h-1.5 w-1.5 rounded-full bg-[#26a69a]"></span>
					Kraken
				</span>
			{/if}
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
