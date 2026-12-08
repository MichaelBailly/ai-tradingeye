<script lang="ts">
	import { TIMEFRAMES, type Timeframe } from '#lib/types/market.ts';

	interface Props {
		timeframe: Timeframe;
		disabled?: boolean;
		onSelect: (timeframe: Timeframe) => void;
	}

	let { timeframe, disabled = false, onSelect }: Props = $props();

	const SHORTCUT_TO_TIMEFRAME: Record<string, Timeframe> = {
		'1': '1H',
		'2': '4H',
		'3': '1D',
		'4': '1W',
		'5': '1M'
	};

	function isEditableElement(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		const tag = target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
		return target.isContentEditable;
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (disabled) return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;

		const mapped = SHORTCUT_TO_TIMEFRAME[event.key];
		if (!mapped) return;

		event.preventDefault();
		onSelect(mapped);
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div
	role="group"
	aria-label="Timeframe selector"
	data-testid="timeframe-selector"
	class="inline-flex items-center gap-0.5 rounded border border-[#2a2e39] bg-[#1e222d] p-0.5"
>
	{#each TIMEFRAMES as tf, index (tf)}
		{@const isActive = tf === timeframe}
		<button
			type="button"
			data-testid="timeframe-btn-{tf}"
			data-active={isActive ? 'true' : 'false'}
			aria-pressed={isActive}
			title="Switch to {tf} (shortcut: {index + 1})"
			{disabled}
			onclick={() => onSelect(tf)}
			class="rounded px-2 py-0.5 text-xs font-medium transition-colors disabled:opacity-50 {isActive
				? 'bg-[#2962ff] text-white'
				: 'text-[#787b86] hover:bg-[#2a2e39] hover:text-[#d1d4dc]'}"
		>
			{tf}
		</button>
	{/each}
</div>
