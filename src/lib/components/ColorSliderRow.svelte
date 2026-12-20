<script lang="ts">
	import OpacitySlider from './OpacitySlider.svelte';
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
		sliderLabel: string;
		sliderTestId?: string;
		valueTestId?: string;
		onValueInput: (value: number) => void;
		onValueChange: (value: number) => void;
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
		sliderLabel,
		sliderTestId = undefined,
		valueTestId = undefined,
		onValueInput,
		onValueChange,
		disabled = false
	}: Props = $props();

	const resolvedColorLabel = $derived(colorLabel ?? `${label} color`);
</script>

<div
	class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 transition-opacity sm:grid-cols-[132px_1fr] {disabled
		? 'opacity-45'
		: ''}"
>
	{#if id}
		<label for={id} class="truncate text-xs text-[var(--ui-text,#d1d4dc)]">{label}</label>
	{:else}
		<span class="truncate text-xs text-[var(--ui-text,#d1d4dc)]">{label}</span>
	{/if}
	<div class="flex items-center gap-2">
		{#if showColor}
			<input
				id={id && showColor ? id : undefined}
				type="color"
				{disabled}
				data-testid={colorTestId}
				aria-label={resolvedColorLabel}
				value={color}
				oninput={(event) => onColorInput?.(event.currentTarget.value)}
				onchange={(event) => onColorChange?.(event.currentTarget.value)}
				class="h-6 w-6 shrink-0 rounded border border-[var(--ui-border,#363a45)] bg-transparent p-0 {disabled
					? 'cursor-not-allowed'
					: 'cursor-pointer'}"
			/>
		{/if}
		<OpacitySlider
			id={!showColor ? id : undefined}
			{color}
			label={sliderLabel}
			{disabled}
			{sliderTestId}
			{valueTestId}
			{value}
			{onValueInput}
			{onValueChange}
		/>
	</div>
</div>
