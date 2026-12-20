<script lang="ts">
	import { hexToRgba } from '#lib/chart/drawings.ts';

	interface Props {
		id?: string;
		label: string;
		color: string;
		value: number;
		disabled?: boolean;
		compact?: boolean;
		sliderTestId?: string;
		valueTestId?: string;
		onValueInput: (opacity: number) => void;
		onValueChange: (opacity: number) => void;
	}

	let {
		id,
		label,
		color,
		value,
		disabled = false,
		compact = false,
		sliderTestId,
		valueTestId,
		onValueInput,
		onValueChange
	}: Props = $props();

	function normalize(percent: number) {
		const bounded = Math.min(100, Math.max(0, percent));
		return bounded < 10 ? Math.round(bounded * 10) / 10 : Math.round(bounded);
	}

	function fromPosition(position: number) {
		return normalize(position ** 2 / 100);
	}

	const stops = $derived(
		Array.from({ length: 21 }, (_, i) => hexToRgba(color, (i / 20) ** 2)).join(', ')
	);
	const percent = $derived(normalize(value));
	let draft = $state<string | null>(null);
	let slider: HTMLInputElement;

	function adjust(event: KeyboardEvent) {
		const up = event.key === 'ArrowRight' || event.key === 'ArrowUp';
		if (!up && event.key !== 'ArrowLeft' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const fine = up ? percent < 10 : percent <= 10;
		onValueChange(normalize(percent + (up ? 1 : -1) * (fine ? 0.1 : 1)));
	}

	function finish(save: boolean) {
		if (draft === null) return;
		const text = draft.trim().replace(',', '.');
		draft = null;
		if (save && text !== String(percent) && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text))
			onValueChange(normalize(Number(text)));
	}

	function editKey(event: KeyboardEvent) {
		if (event.key !== 'Enter' && event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		finish(event.key === 'Enter');
		slider.focus();
	}
</script>

<div class="flex min-w-0 items-center {compact ? 'gap-1 text-[10px]' : 'flex-1 gap-2 text-[11px]'}">
	<input
		{@attach (node: HTMLInputElement) => {
			slider = node;
		}}
		{id}
		type="range"
		{disabled}
		min="0"
		max="100"
		step="any"
		aria-label={label}
		aria-valuetext="{percent}%"
		data-testid={sliderTestId}
		value={Math.sqrt(value * 100)}
		oninput={(event) => onValueInput(fromPosition(event.currentTarget.valueAsNumber))}
		onchange={(event) => onValueChange(fromPosition(event.currentTarget.valueAsNumber))}
		onkeydown={adjust}
		style:--stops={stops}
		class="min-w-0 {compact ? 'w-14' : 'flex-1'}"
	/>
	{#if draft !== null}
		<input
			type="text"
			inputmode="decimal"
			data-escape-cancel
			aria-label="{label} percentage"
			class="w-10 rounded bg-[var(--ui-canvas,#131722)] text-right font-mono text-[var(--ui-text,#d1d4dc)] outline-1 outline-[var(--ui-accent,#2962ff)]"
			bind:value={draft}
			{@attach (node: HTMLInputElement) => {
				node.focus();
				node.select();
			}}
			onkeydown={editKey}
			onblur={() => finish(true)}
		/>
	{:else}
		<button
			type="button"
			{disabled}
			data-testid={valueTestId}
			aria-label="Edit {label} percentage"
			class="w-10 shrink-0 rounded text-right font-mono text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)] focus-visible:outline-[var(--ui-accent,#2962ff)]"
			onclick={() => (draft = String(percent))}
		>
			{percent}%
		</button>
	{/if}
</div>

<style>
	input[type='range'] {
		appearance: none;
		height: 8px;
		border-radius: 4px;
		background:
			linear-gradient(to right, var(--stops)),
			conic-gradient(#787b86 25%, #363a45 0 50%, #787b86 0 75%, #363a45 0) 0 0 / 8px 8px;
		cursor: pointer;
	}
	input:disabled {
		cursor: not-allowed;
	}
	input[type='range']:focus-visible {
		outline: 2px solid #2962ff;
		outline-offset: 3px;
	}
	input::-webkit-slider-thumb {
		appearance: none;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 1px solid #363a45;
		background: white;
	}
	input::-moz-range-thumb {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		border: 1px solid #363a45;
		background: white;
	}
</style>
