<script lang="ts">
	import { untrack } from 'svelte';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import PairSwitcher from '#lib/components/PairSwitcher.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import {
		formatPairForUrl,
		type Candle,
		type CandlesResponse,
		type Pair,
		type PairsResponse
	} from '#lib/types/market.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let timezone: TimezoneMode = $state('local');
	let activePair = $state(untrack(() => data.pair));
	let activeTimeframe = $state(untrack(() => data.timeframe));
	let candles = $state<Candle[]>(untrack(() => data.candles));
	let stale = $state(untrack(() => data.stale));
	let error = $state<string | null>(untrack(() => data.error));
	let priceDecimals = $state<number | undefined>(untrack(() => data.priceDecimals));
	let pairs = $state<Pair[]>(untrack(() => data.pairs));
	let pairsStale = $state(untrack(() => data.pairsStale));
	let loadingPairs = $state(false);
	let loadingCandles = $state(false);

	let candleRequestSeq = 0;

	function syncPairToUrl(pairDisplayName: string): void {
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		url.searchParams.set('pair', formatPairForUrl(pairDisplayName));
		window.history.replaceState(window.history.state, '', url.toString());
	}

	async function ensurePairsLoaded(): Promise<void> {
		if (pairs.length > 0 || loadingPairs) return;
		loadingPairs = true;
		try {
			const response = await fetch('/api/pairs');
			if (!response.ok) return;
			const payload = (await response.json()) as PairsResponse;
			pairs = payload.pairs;
			pairsStale = payload.stale;
			const match = payload.pairs.find((p) => p.displayName === activePair);
			if (match) {
				priceDecimals = match.priceDecimals;
			}
		} catch {
			pairsStale = true;
		} finally {
			loadingPairs = false;
		}
	}

	async function handleSelectPair(selected: Pair): Promise<void> {
		activePair = selected.displayName;
		priceDecimals = selected.priceDecimals;
		syncPairToUrl(selected.displayName);

		const reqId = ++candleRequestSeq;
		loadingCandles = true;
		error = null;

		try {
			const params = new URLSearchParams({
				pair: selected.displayName,
				tf: activeTimeframe
			});
			const response = await fetch(`/api/candles?${params.toString()}`);
			const payload = (await response.json()) as CandlesResponse & { error?: string };

			if (reqId !== candleRequestSeq) return;

			if (!response.ok) {
				candles = [];
				stale = true;
				error = payload.error ?? `Unable to load ${selected.displayName} (${activeTimeframe})`;
				return;
			}

			candles = payload.candles;
			stale = payload.stale;
			error = payload.error ?? null;
		} catch (err) {
			if (reqId !== candleRequestSeq) return;
			candles = [];
			stale = true;
			error = err instanceof Error ? err.message : 'Unable to load market data from Kraken';
		} finally {
			if (reqId === candleRequestSeq) {
				loadingCandles = false;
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
				{pairs}
				loading={loadingPairs}
				stale={pairsStale}
				onSelect={handleSelectPair}
				onOpen={ensurePairsLoaded}
			/>
			<span
				class="rounded bg-[#2962ff]/20 px-2 py-0.5 text-xs font-medium text-[#5b9cf6]"
				data-testid="active-timeframe"
			>
				{activeTimeframe}
			</span>
			{#if loadingCandles}
				<span class="text-xs text-[#787b86]" data-testid="loading-candles">Loading...</span>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			{#if stale}
				<span
					class="inline-flex items-center gap-1.5 rounded bg-amber-500/15 px-2 py-0.5 text-amber-300"
					data-testid="stale-indicator"
					title={error ?? 'Serving cached SQLite data'}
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
		{#if candles.length === 0 && error}
			<div class="flex h-full w-full items-center justify-center p-6 text-center">
				<div class="max-w-md rounded border border-[#2a2e39] bg-[#1e222d] p-4">
					<p class="font-medium text-white">Unable to load {activePair} ({activeTimeframe})</p>
					<p class="mt-1 text-xs text-[#787b86]">{error}</p>
				</div>
			</div>
		{:else}
			<CandlestickChart
				{candles}
				pair={activePair}
				timeframe={activeTimeframe}
				{priceDecimals}
				{stale}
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
