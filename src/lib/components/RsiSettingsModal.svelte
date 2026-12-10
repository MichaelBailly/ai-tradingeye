<script lang="ts">
	import { untrack } from 'svelte';
	import { isValidRsiLength } from '#lib/chart/rsi.ts';

	interface Props {
		length: number;
		onLengthChange: (length: number) => void;
		onClose: () => void;
	}

	let { length, onLengthChange, onClose }: Props = $props();
	let lengthInput = $state(untrack(() => String(length)));
	let error = $state('');

	function handleInput(event: Event): void {
		lengthInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(lengthInput);
		if (!lengthInput.trim() || !isValidRsiLength(value)) {
			error = 'Enter a whole number from 1 to 500.';
			return;
		}
		error = '';
		onLengthChange(value);
	}

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function focusDialog(element: HTMLDivElement) {
		const previousFocus = document.activeElement;
		const input = element.querySelector('input');
		const close = element.querySelector('button');
		input?.focus();
		function handleKeydown(event: KeyboardEvent): void {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				onClose();
			} else if (event.key === 'Tab') {
				event.preventDefault();
				(document.activeElement === input ? close : input)?.focus();
			}
		}
		window.addEventListener('keydown', handleKeydown, { capture: true });
		return () => {
			window.removeEventListener('keydown', handleKeydown, { capture: true });
			if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
		};
	}
</script>

<div
	role="presentation"
	data-testid="rsi-settings-backdrop"
	data-suppress-chart-shortcuts="true"
	class="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4"
	onpointerdown={(event) => {
		event.stopPropagation();
		if (event.target === event.currentTarget) onClose();
	}}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<div
		{@attach focusDialog}
		role="dialog"
		aria-modal="true"
		aria-labelledby="rsi-settings-title"
		tabindex="-1"
		data-testid="rsi-settings-modal"
		data-suppress-chart-shortcuts="true"
		class="w-full max-w-[380px] rounded-lg border border-[#363a45] bg-[#1e222d] text-xs text-[#d1d4dc] shadow-2xl"
		onpointerdown={stopPropagation}
		onpointerup={stopPropagation}
		onmousedown={stopPropagation}
		ondblclick={stopPropagation}
		onwheel={stopPropagation}
	>
		<header class="flex items-center justify-between border-b border-[#2a2e39] px-4 py-2.5">
			<h2 id="rsi-settings-title" class="text-sm font-semibold text-white">RSI Settings</h2>
			<button
				type="button"
				aria-label="Close RSI Settings"
				class="rounded px-2 py-1 text-[#787b86] hover:bg-[#2a2e39] hover:text-white"
				onclick={onClose}
			>
				✕
			</button>
		</header>
		<div class="space-y-2 p-4">
			<label for="rsi-length" class="block">RSI length</label>
			<input
				id="rsi-length"
				type="text"
				inputmode="numeric"
				value={lengthInput}
				oninput={handleInput}
				aria-invalid={error ? 'true' : undefined}
				aria-describedby="rsi-length-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="rsi-length-help" class="text-[#b2b5be]">
				{#if error}<span role="alert">{error}</span>{:else}Whole numbers from 1 to 500.{/if}
			</p>
		</div>
	</div>
</div>
