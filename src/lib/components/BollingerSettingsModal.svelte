<script lang="ts">
	import { untrack } from 'svelte';
	import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/chart/bollinger.ts';

	interface Props {
		length: number;
		multiplier: number;
		onMultiplierChange: (multiplier: number) => void;
		onLengthChange: (length: number) => void;
		onClose: () => void;
	}

	let { length, multiplier, onLengthChange, onMultiplierChange, onClose }: Props = $props();
	let lengthInput = $state(untrack(() => String(length)));
	let error = $state('');
	let multiplierInput = $state(untrack(() => String(multiplier)));
	let multiplierError = $state('');
	function handleMultiplierInput(event: Event): void {
		multiplierInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(multiplierInput);
		if (!multiplierInput.trim() || !isValidBollingerMultiplier(value)) {
			multiplierError = 'Enter a number from 0.1 to 10 in increments of 0.1.';
			return;
		}
		multiplierError = '';
		onMultiplierChange(value);
	}

	function handleInput(event: Event): void {
		lengthInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(lengthInput);
		if (!lengthInput.trim() || !isValidBollingerLength(value)) {
			error = 'Enter a whole number from 2 to 500.';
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
		const controls = Array.from(element.querySelectorAll<HTMLElement>('button, input'));
		input?.focus();
		function handleKeydown(event: KeyboardEvent): void {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				onClose();
			} else if (event.key === 'Tab') {
				event.preventDefault();
				const index = controls.indexOf(document.activeElement as HTMLElement);
				controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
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
	data-testid="bollinger-settings-backdrop"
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
		aria-labelledby="bollinger-settings-title"
		tabindex="-1"
		data-testid="bollinger-settings-modal"
		data-suppress-chart-shortcuts="true"
		class="w-full max-w-[380px] rounded-lg border border-[#363a45] bg-[#1e222d] text-xs text-[#d1d4dc] shadow-2xl"
		onpointerdown={stopPropagation}
		onpointerup={stopPropagation}
		onmousedown={stopPropagation}
		ondblclick={stopPropagation}
		onwheel={stopPropagation}
	>
		<header class="flex items-center justify-between border-b border-[#2a2e39] px-4 py-2.5">
			<h2 id="bollinger-settings-title" class="text-sm font-semibold text-white">
				Bollinger Bands Settings
			</h2>
			<button
				type="button"
				aria-label="Close Bollinger Bands Settings"
				class="rounded px-2 py-1 text-[#787b86] hover:bg-[#2a2e39] hover:text-white"
				onclick={onClose}
			>
				✕
			</button>
		</header>
		<div class="space-y-2 p-4">
			<label for="bollinger-length" class="block">Bollinger Bands length</label>
			<input
				id="bollinger-length"
				type="text"
				inputmode="numeric"
				value={lengthInput}
				oninput={handleInput}
				aria-invalid={error ? 'true' : undefined}
				aria-describedby="bollinger-length-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="bollinger-length-help" class="text-[#b2b5be]">
				{#if error}<span role="alert">{error}</span>{:else}Whole numbers from 2 to 500.{/if}
			</p>
			<label for="bollinger-multiplier" class="block">Bollinger Bands multiplier</label>
			<input
				id="bollinger-multiplier"
				type="text"
				inputmode="decimal"
				value={multiplierInput}
				oninput={handleMultiplierInput}
				aria-invalid={multiplierError ? 'true' : undefined}
				aria-describedby="bollinger-multiplier-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="bollinger-multiplier-help" class="text-[#b2b5be]">
				{#if multiplierError}<span role="alert">{multiplierError}</span>{:else}0.1 to 10 in
					increments of 0.1.{/if}
			</p>
		</div>
	</div>
</div>
