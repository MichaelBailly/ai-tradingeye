<script lang="ts">
	import {
		DEFAULT_BACKGROUND_APPEARANCE,
		DEFAULT_CANDLES_APPEARANCE
	} from '#lib/chart/appearance.ts';
	import { hexToRgba } from '#lib/chart/drawings.ts';
	import { formatCandleChange, formatPrice } from '#lib/chart/priceScale.ts';
	import { isGapCandle, type AssetClass, type Candle, type Timeframe } from '#lib/types/market.ts';

	interface Props {
		instrument: string;
		timeframe: Timeframe;
		candle: Candle | null;
		priceDecimals?: number;
		volumeDecimals?: number;
		hideVolume?: boolean;
		adaptivePrecision?: boolean;
		priceStep?: number;
		theoreticalBounds?: boolean;
		assetClass?: AssetClass;
		backdropColor?: string;
		bullishColor?: string;
		bearishColor?: string;
	}

	let {
		instrument,
		timeframe,
		candle,
		priceDecimals = undefined,
		volumeDecimals = undefined,
		hideVolume = false,
		adaptivePrecision = false,
		priceStep = undefined,
		theoreticalBounds = false,
		assetClass = undefined,
		backdropColor = DEFAULT_BACKGROUND_APPEARANCE.solidColor,
		bullishColor = DEFAULT_CANDLES_APPEARANCE.body.bullish,
		bearishColor = DEFAULT_CANDLES_APPEARANCE.body.bearish
	}: Props = $props();

	function formatVolume(volume: number, decimals?: number): string {
		if (decimals === 0) {
			return Math.round(volume).toLocaleString('en-US', {
				maximumFractionDigits: 0
			});
		}
		if (volume >= 1_000_000_000) return `${(volume / 1_000_000_000).toFixed(2)}B`;
		if (volume >= 1_000_000) return `${(volume / 1_000_000).toFixed(2)}M`;
		if (volume >= 1_000) return `${(volume / 1_000).toFixed(2)}K`;
		if (volume >= 1) return volume.toFixed(2);
		return volume.toFixed(4);
	}

	const priceFormatOptions = $derived(
		adaptivePrecision ? { adaptive: true, step: priceStep } : undefined
	);
	const isGap = $derived(isGapCandle(candle));
	const isBullish = $derived(candle && !isGap ? candle.close >= candle.open : true);
	const valueColor = $derived(isBullish ? bullishColor : bearishColor);
	const legendBackdropStyle = $derived(hexToRgba(backdropColor, 0.75));
</script>

<div
	data-testid="ohlcv-legend"
	style:background-color={legendBackdropStyle}
	class="pointer-events-none absolute top-2 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-2 py-1 font-mono text-xs tabular-nums backdrop-blur-[2px]"
>
	<span class="font-sans font-semibold text-white" data-testid="legend-instrument">
		{instrument}
	</span>
	<span class="font-sans text-[var(--ui-muted,#787b86)]" data-testid="legend-timeframe"
		>{timeframe}</span
	>

	{#if candle && isGap}
		<span
			data-testid="legend-gap-reason"
			class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--ui-text,#d1d4dc)]"
		>
			Gap — {candle.gapReason ?? 'Calculation undefined'}
		</span>
	{:else if candle}
		<span class="text-[var(--ui-muted,#787b86)]">
			O
			<span style:color={valueColor} data-testid="legend-open">
				{formatPrice(candle.open, priceDecimals, assetClass, priceFormatOptions)}
			</span>
		</span>
		<span
			class="text-[var(--ui-muted,#787b86)]"
			title={theoreticalBounds ? 'Theoretical high bound' : undefined}
		>
			H
			<span style:color={valueColor} data-testid="legend-high">
				{formatPrice(candle.high, priceDecimals, assetClass, priceFormatOptions)}
			</span>
		</span>
		<span
			class="text-[var(--ui-muted,#787b86)]"
			title={theoreticalBounds ? 'Theoretical low bound' : undefined}
		>
			L
			<span style:color={valueColor} data-testid="legend-low">
				{formatPrice(candle.low, priceDecimals, assetClass, priceFormatOptions)}
			</span>
		</span>
		<span class="text-[var(--ui-muted,#787b86)]">
			C
			<span style:color={valueColor} data-testid="legend-close">
				{formatPrice(candle.close, priceDecimals, assetClass, priceFormatOptions)}
			</span>
		</span>
		<span style:color={valueColor} data-testid="legend-change">
			{formatCandleChange(candle.open, candle.close, priceDecimals, assetClass, priceFormatOptions)}
		</span>
		{#if !hideVolume}
			<span class="text-[var(--ui-muted,#787b86)]">
				Vol <span class="text-[var(--ui-text,#d1d4dc)]" data-testid="legend-volume">
					{formatVolume(candle.volume, volumeDecimals)}
				</span>
			</span>
		{/if}
	{/if}
	{#if theoreticalBounds}
		<span
			data-testid="legend-theoretical-bounds"
			title="High and low wicks are theoretical bounds calculated from constituent Candle ranges"
			class="rounded border border-[var(--ui-border,#363a45)] px-1.5 py-0.5 font-sans text-[10px] text-[var(--ui-muted,#787b86)]"
		>
			Theoretical bounds
		</span>
	{/if}
</div>
