<script lang="ts">
	import { DEFAULT_BACKGROUND_APPEARANCE } from '#lib/chart/appearance.ts';
	import { hexToRgba } from '#lib/chart/drawings.ts';
	import { formatPrice } from '#lib/chart/priceScale.ts';
	import type { Candle, Timeframe } from '#lib/types/market.ts';

	interface Props {
		pair: string;
		timeframe: Timeframe;
		candle: Candle | null;
		priceDecimals?: number;
		backdropColor?: string;
	}

	let {
		pair,
		timeframe,
		candle,
		priceDecimals = undefined,
		backdropColor = DEFAULT_BACKGROUND_APPEARANCE.solidColor
	}: Props = $props();

	function formatVolume(volume: number): string {
		if (volume >= 1_000_000_000) return `${(volume / 1_000_000_000).toFixed(2)}B`;
		if (volume >= 1_000_000) return `${(volume / 1_000_000).toFixed(2)}M`;
		if (volume >= 1_000) return `${(volume / 1_000).toFixed(2)}K`;
		if (volume >= 1) return volume.toFixed(2);
		return volume.toFixed(4);
	}

	function formatPercentChange(open: number, close: number): string {
		const pct = open !== 0 ? ((close - open) / open) * 100 : 0;
		const sign = pct >= 0 ? '+' : '';
		return `${sign}${pct.toFixed(2)}%`;
	}

	const isBullish = $derived(candle ? candle.close >= candle.open : true);
	const valueColorClass = $derived(isBullish ? 'text-[#26a69a]' : 'text-[#ef5350]');
	const legendBackdropStyle = $derived(hexToRgba(backdropColor, 0.75));
</script>

<div
	data-testid="ohlcv-legend"
	style:background-color={legendBackdropStyle}
	class="pointer-events-none absolute top-2 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-2 py-1 font-mono text-xs tabular-nums backdrop-blur-[2px]"
>
	<span class="font-sans font-semibold text-white" data-testid="legend-pair">{pair}</span>
	<span class="font-sans text-[#787b86]" data-testid="legend-timeframe">{timeframe}</span>

	{#if candle}
		<span class="text-[#787b86]">
			O
			<span class={valueColorClass} data-testid="legend-open">
				{formatPrice(candle.open, priceDecimals)}
			</span>
		</span>
		<span class="text-[#787b86]">
			H
			<span class={valueColorClass} data-testid="legend-high">
				{formatPrice(candle.high, priceDecimals)}
			</span>
		</span>
		<span class="text-[#787b86]">
			L
			<span class={valueColorClass} data-testid="legend-low">
				{formatPrice(candle.low, priceDecimals)}
			</span>
		</span>
		<span class="text-[#787b86]">
			C
			<span class={valueColorClass} data-testid="legend-close">
				{formatPrice(candle.close, priceDecimals)}
			</span>
		</span>
		<span class={valueColorClass} data-testid="legend-change">
			{formatPercentChange(candle.open, candle.close)}
		</span>
		<span class="text-[#787b86]">
			Vol <span class="text-[#d1d4dc]" data-testid="legend-volume">
				{formatVolume(candle.volume)}
			</span>
		</span>
	{/if}
</div>
