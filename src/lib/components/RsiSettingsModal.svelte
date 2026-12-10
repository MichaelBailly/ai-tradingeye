<script lang="ts">
	import {
		DEFAULT_RSI_THRESHOLDS,
		isValidRsiThresholds,
		type RsiThresholds
	} from '#lib/chart/rsi.ts';
	import { untrack } from 'svelte';
	import IndicatorAppearanceControls from './IndicatorAppearanceControls.svelte';
	import {
		DEFAULT_RSI_APPEARANCE,
		type RsiAppearance,
		type IndicatorElementAppearance
	} from '#lib/indicators/appearance.ts';
	import { trapDialogFocus } from './dialogFocus';
	import { isValidSwingStrength, isValidRsiPatternSpan } from '#lib/chart/rsiPatterns.ts';
	import { isValidRsiLength } from '#lib/indicators/settings.ts';
	import { DEFAULT_RSI_PATTERN_SETTINGS } from '#lib/indicators/appliedSettings.ts';

	interface Props {
		length: number;
		swingStrength?: number;
		maxPatternSpan?: number;
		divergenceEnabled?: boolean;
		failureSwingsEnabled?: boolean;
		onSwingStrengthChange?: (value: number) => void;
		onMaxPatternSpanChange?: (value: number) => void;
		onDivergenceToggle?: () => void;
		onFailureSwingsToggle?: () => void;
		thresholds?: RsiThresholds;
		onThresholdsChange?: (thresholds: RsiThresholds) => void;
		appearance?: RsiAppearance;
		onAppearanceChange?: (
			element: keyof RsiAppearance,
			appearance: IndicatorElementAppearance
		) => void;
		onLengthChange: (length: number) => void;
		onClose: () => void;
	}

	let {
		length,
		swingStrength = DEFAULT_RSI_PATTERN_SETTINGS.swingStrength,
		maxPatternSpan = DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan,
		divergenceEnabled = DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled,
		failureSwingsEnabled = DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled,
		onSwingStrengthChange,
		onMaxPatternSpanChange,
		onDivergenceToggle,
		onFailureSwingsToggle,
		thresholds = DEFAULT_RSI_THRESHOLDS,
		onThresholdsChange,
		appearance = DEFAULT_RSI_APPEARANCE,
		onAppearanceChange,
		onLengthChange,
		onClose
	}: Props = $props();
	let lengthInput = $state(untrack(() => String(length)));
	let error = $state('');
	let strengthInput = $state(untrack(() => String(swingStrength)));
	let spanInput = $state(untrack(() => String(maxPatternSpan)));
	let strengthError = $state('');
	let spanError = $state('');
	let lowerInput = $state(untrack(() => String(thresholds.lower)));
	let upperInput = $state(untrack(() => String(thresholds.upper)));
	let thresholdsError = $state('');
	const elements = [
		['line', 'Normal RSI line'],
		['divergence', 'Regular RSI Divergence'],
		['failureSwing', 'RSI Failure Swings'],
		['belowThreshold', 'Below-threshold RSI line'],
		['aboveThreshold', 'Above-threshold RSI line'],
		['shade', 'Shaded area'],
		['lowerGuide', 'Lower guide'],
		['centerGuide', 'Center guide'],
		['upperGuide', 'Upper guide']
	] as const;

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

	function handleStrength(event: Event): void {
		strengthInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(strengthInput);
		strengthError =
			!strengthInput.trim() || !isValidSwingStrength(value)
				? 'Enter a whole number from 1 to 10.'
				: '';
		if (!strengthError) onSwingStrengthChange?.(value);
	}

	function handleSpan(event: Event): void {
		spanInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(spanInput);
		spanError =
			!spanInput.trim() || !isValidRsiPatternSpan(value)
				? 'Enter a positive whole number of Candles.'
				: '';
		if (!spanError) onMaxPatternSpanChange?.(value);
	}

	function changeThreshold(boundary: 'lower' | 'upper', event: Event): void {
		const input = (event.currentTarget as HTMLInputElement).value;
		if (boundary === 'lower') lowerInput = input;
		else upperInput = input;
		const next = { lower: Number(lowerInput), upper: Number(upperInput) };
		if (!lowerInput.trim() || !upperInput.trim() || !isValidRsiThresholds(next)) {
			thresholdsError = 'Enter thresholds from 0 to 100 with lower strictly below upper.';
			return;
		}
		thresholdsError = '';
		onThresholdsChange?.(next);
	}

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function focusDialog(element: HTMLDivElement) {
		return trapDialogFocus(element, () => onClose());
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
		class="max-h-full w-full max-w-[420px] overflow-y-auto rounded-lg border border-[#363a45] bg-[#1e222d] text-xs text-[#d1d4dc] shadow-2xl"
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
			<label for="rsi-strength" class="block">Swing Strength</label>
			<input
				id="rsi-strength"
				type="text"
				inputmode="numeric"
				value={strengthInput}
				oninput={handleStrength}
				aria-invalid={strengthError ? 'true' : undefined}
				aria-describedby="rsi-strength-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="rsi-strength-help" class="text-[#b2b5be]">
				{#if strengthError}<span role="alert">{strengthError}</span>{:else}1–10 closed Candles on
					each side.{/if}
			</p>
			<label for="rsi-span" class="block">Maximum RSI Pattern Span</label>
			<input
				id="rsi-span"
				type="text"
				inputmode="numeric"
				value={spanInput}
				oninput={handleSpan}
				aria-invalid={spanError ? 'true' : undefined}
				aria-describedby="rsi-span-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="rsi-span-help" class="text-[#b2b5be]">
				{#if spanError}<span role="alert">{spanError}</span>{:else}Maximum distance in Candle slots.{/if}
			</p>
			<label class="flex items-center gap-2">
				<input
					type="checkbox"
					checked={divergenceEnabled}
					onchange={() => onDivergenceToggle?.()}
				/>Regular RSI Divergence
			</label>
			<label class="flex items-center gap-2">
				<input
					type="checkbox"
					checked={failureSwingsEnabled}
					onchange={() => onFailureSwingsToggle?.()}
				/>RSI Failure Swings
			</label>
			<label for="rsi-lower" class="block">Lower RSI threshold</label>
			<input
				id="rsi-lower"
				type="text"
				inputmode="decimal"
				value={lowerInput}
				oninput={(event) => changeThreshold('lower', event)}
				aria-invalid={thresholdsError ? 'true' : undefined}
				aria-describedby="rsi-thresholds-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<label for="rsi-upper" class="block">Upper RSI threshold</label>
			<input
				id="rsi-upper"
				type="text"
				inputmode="decimal"
				value={upperInput}
				oninput={(event) => changeThreshold('upper', event)}
				aria-invalid={thresholdsError ? 'true' : undefined}
				aria-describedby="rsi-thresholds-help"
				class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 text-sm"
			/>
			<p id="rsi-thresholds-help" class="text-[#b2b5be]">
				{#if thresholdsError}<span role="alert">{thresholdsError}</span>{:else}0–100; lower must be
					below upper.{/if}
			</p>
			{#each elements as [key, label] (key)}
				<IndicatorAppearanceControls
					id="rsi-{key}"
					{label}
					appearance={appearance[key]}
					onChange={(value: IndicatorElementAppearance) => onAppearanceChange?.(key, value)}
				/>
			{/each}
		</div>
	</div>
</div>
