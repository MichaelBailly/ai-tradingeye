<script lang="ts">
	interface Props {
		id?: string;
		label: string;
		color?: string;
		showColor?: boolean;
		colorLabel?: string;
		colorTestId?: string;
		onColorInput?: (color: string) => void;
		onColorChange?: (color: string) => void;
		value: number;
		min?: number;
		max?: number;
		sliderLabel: string;
		sliderTestId?: string;
		valueTestId?: string;
		onValueInput: (value: number) => void;
		onValueChange?: (value: number) => void;
		disabled?: boolean;
	}

	let {
		id = undefined,
		label,
		color = '#2962ff',
		showColor = true,
		colorLabel = undefined,
		colorTestId = undefined,
		onColorInput = undefined,
		onColorChange = undefined,
		value,
		min = 0,
		max = 100,
		sliderLabel,
		sliderTestId = undefined,
		valueTestId = undefined,
		onValueInput,
		onValueChange = undefined,
		disabled = false
	}: Props = $props();

	const roundedValue = $derived(Math.round(value));
	const resolvedColorLabel = $derived(colorLabel ?? `${label} color`);
</script>

<div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]">
	{#if id}
		<label for={id} class="truncate text-xs text-[#d1d4dc]">{label}</label>
	{:else}
		<span class="truncate text-xs text-[#d1d4dc]">{label}</span>
	{/if}
	<div class="flex items-center gap-2">
		{#if showColor}
			<input
				id={id && showColor ? id : undefined}
				type="color"
				data-testid={colorTestId}
				aria-label={resolvedColorLabel}
				value={color}
				{disabled}
				oninput={(event) => onColorInput?.(event.currentTarget.value)}
				onchange={(event) => onColorChange?.(event.currentTarget.value)}
				class="h-6 w-6 shrink-0 cursor-pointer rounded border border-[#363a45] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-40"
			/>
		{/if}
		<input
			id={id && !showColor ? id : undefined}
			type="range"
			{min}
			{max}
			step="1"
			data-testid={sliderTestId}
			aria-label={sliderLabel}
			value={roundedValue}
			{disabled}
			oninput={(event) => onValueInput(Number(event.currentTarget.value))}
			onchange={(event) => onValueChange?.(Number(event.currentTarget.value))}
			class="h-1.5 min-w-0 flex-1 cursor-pointer accent-[#2962ff] disabled:cursor-not-allowed disabled:opacity-40"
		/>
		<span
			data-testid={valueTestId}
			class="w-9 shrink-0 text-right font-mono text-[11px] text-[#787b86]"
		>
			{roundedValue}%
		</span>
	</div>
</div>
