<script lang="ts">
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let timezone: TimezoneMode = $state('local');
</script>

<div class="flex h-full w-full flex-col bg-[#131722] text-[#d1d4dc]">
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#2a2e39] px-3 text-sm"
	>
		<div class="flex items-center gap-3">
			<span class="font-semibold tracking-tight text-white" data-testid="active-pair">
				{data.pair}
			</span>
			<span
				class="rounded bg-[#2962ff]/20 px-2 py-0.5 text-xs font-medium text-[#5b9cf6]"
				data-testid="active-timeframe"
			>
				{data.timeframe}
			</span>
		</div>

		<div class="flex items-center gap-2 text-xs">
			{#if data.stale}
				<span
					class="inline-flex items-center gap-1.5 rounded bg-amber-500/15 px-2 py-0.5 text-amber-300"
					data-testid="stale-indicator"
					title={data.error ?? 'Serving cached SQLite data'}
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
		{#if data.candles.length === 0 && data.error}
			<div class="flex h-full w-full items-center justify-center p-6 text-center">
				<div class="max-w-md rounded border border-[#2a2e39] bg-[#1e222d] p-4">
					<p class="font-medium text-white">Unable to load {data.pair} ({data.timeframe})</p>
					<p class="mt-1 text-xs text-[#787b86]">{data.error}</p>
				</div>
			</div>
		{:else}
			<CandlestickChart
				candles={data.candles}
				pair={data.pair}
				timeframe={data.timeframe}
				stale={data.stale}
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
