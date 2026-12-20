<script lang="ts">
	import {
		DEFAULT_RSI_THRESHOLDS,
		isValidRsiThresholds,
		type RsiThresholds
	} from '#lib/chart/rsi.ts';
	import {
		DEFAULT_RSI_APPEARANCE,
		isValidAppearanceColor,
		type RsiAppearance,
		type IndicatorElementAppearance
	} from '#lib/indicators/appearance.ts';
	import { isValidSwingStrength, isValidRsiPatternSpan } from '#lib/chart/rsiPatterns.ts';
	import { isValidRsiLength } from '#lib/indicators/settings.ts';
	import {
		DEFAULT_APPLIED_INDICATOR_SETTINGS,
		DEFAULT_RSI_PATTERN_SETTINGS
	} from '#lib/indicators/appliedSettings.ts';
	import SettingsDialog from './SettingsDialog.svelte';
	import SettingsField from './SettingsField.svelte';
	import ColorSliderRow from './ColorSliderRow.svelte';

	interface Props {
		length: number;
		appearanceDisabled?: boolean;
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
			appearance: IndicatorElementAppearance,
			preview?: boolean
		) => void;
		onLengthChange: (length: number) => void;
		onReset?: () => void;
		onClose: () => void;
	}

	let {
		length,
		appearanceDisabled = false,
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
		onReset,
		onClose
	}: Props = $props();

	const TABS = [
		{ id: 'inputs', label: 'Inputs' },
		{ id: 'style', label: 'Style' }
	] as const;

	let activeTab = $state<'inputs' | 'style'>('inputs');

	// Compare applied values before recomputing writable drafts. Appearance updates
	// publish a new settings snapshot without changing these calculation inputs.
	const appliedLength = $derived(length);
	const appliedStrength = $derived(swingStrength);
	const appliedSpan = $derived(maxPatternSpan);
	const appliedLower = $derived(thresholds.lower);
	const appliedUpper = $derived(thresholds.upper);
	let lengthInput = $derived(String(appliedLength));
	let error = $derived((void appliedLength, ''));
	let strengthInput = $derived(String(appliedStrength));
	let strengthError = $derived((void appliedStrength, ''));
	let spanInput = $derived(String(appliedSpan));
	let spanError = $derived((void appliedSpan, ''));
	let lowerInput = $derived(String(appliedLower));
	let upperInput = $derived(String(appliedUpper));
	let thresholdsError = $derived((void appliedLower, void appliedUpper, ''));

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

	function handleReset(): void {
		onReset?.();
		lengthInput = String(DEFAULT_APPLIED_INDICATOR_SETTINGS.rsi.length);
		strengthInput = String(DEFAULT_RSI_PATTERN_SETTINGS.swingStrength);
		spanInput = String(DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan);
		lowerInput = String(DEFAULT_RSI_THRESHOLDS.lower);
		upperInput = String(DEFAULT_RSI_THRESHOLDS.upper);
		error = '';
		strengthError = '';
		spanError = '';
		thresholdsError = '';
	}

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
		if (!strengthError) {
			onSwingStrengthChange?.(value);
		}
	}

	function handleSpan(event: Event): void {
		spanInput = (event.currentTarget as HTMLInputElement).value;
		const value = Number(spanInput);
		spanError =
			!spanInput.trim() || !isValidRsiPatternSpan(value)
				? 'Enter a positive whole number of Candles.'
				: '';
		if (!spanError) {
			onMaxPatternSpanChange?.(value);
		}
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
</script>

<SettingsDialog
	title="RSI Settings"
	titleId="rsi-settings-title"
	closeLabel="Close RSI Settings"
	backdropTestId="rsi-settings-backdrop"
	modalTestId="rsi-settings-modal"
	size="md"
	tabs={TABS}
	{activeTab}
	onTabChange={(tabId) => {
		activeTab = tabId as 'inputs' | 'style';
	}}
	onReset={onReset ? handleReset : undefined}
	resetDisabled={appearanceDisabled}
	{onClose}
>
	<div
		role="tabpanel"
		id="rsi-settings-title-panel-inputs"
		aria-labelledby="rsi-settings-title-tab-inputs"
		hidden={activeTab !== 'inputs'}
		class="space-y-3"
	>
		<SettingsField
			id="rsi-length"
			label="RSI length"
			inputmode="numeric"
			value={lengthInput}
			oninput={handleInput}
			{error}
			hint="Whole numbers from 1 to 500."
		/>

		<div class="space-y-1">
			<div class="grid grid-cols-2 gap-3">
				<SettingsField
					id="rsi-lower"
					label="Lower RSI threshold"
					inputmode="decimal"
					value={lowerInput}
					oninput={(event: Event) => changeThreshold('lower', event)}
					invalid={Boolean(thresholdsError)}
					helpId="rsi-thresholds-help"
					showHelp={false}
				/>
				<SettingsField
					id="rsi-upper"
					label="Upper RSI threshold"
					inputmode="decimal"
					value={upperInput}
					oninput={(event: Event) => changeThreshold('upper', event)}
					invalid={Boolean(thresholdsError)}
					helpId="rsi-thresholds-help"
					showHelp={false}
				/>
			</div>
			<p
				id="rsi-thresholds-help"
				class="text-[11px] {thresholdsError ? 'text-[#ef5350]' : 'text-[var(--ui-muted,#787b86)]'}"
			>
				{#if thresholdsError}<span role="alert">{thresholdsError}</span>{:else}0–100; lower must be
					below upper.{/if}
			</p>
		</div>

		<hr class="border-[var(--ui-divider,#2a2e39)]" />

		<SettingsField
			id="rsi-strength"
			label="Swing Strength"
			inputmode="numeric"
			value={strengthInput}
			oninput={handleStrength}
			error={strengthError}
			hint="1–10 closed Candles on each side."
		/>

		<SettingsField
			id="rsi-span"
			label="Maximum RSI Pattern Span"
			inputmode="numeric"
			value={spanInput}
			oninput={handleSpan}
			error={spanError}
			hint="Maximum distance in Candle slots."
		/>

		<div class="space-y-2 pt-1">
			<label class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ui-text,#d1d4dc)]">
				<input
					type="checkbox"
					checked={divergenceEnabled}
					onchange={() => onDivergenceToggle?.()}
					class="rounded border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] accent-[var(--ui-accent,#2962ff)]"
				/>
				Regular RSI Divergence
			</label>
			<label class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ui-text,#d1d4dc)]">
				<input
					type="checkbox"
					checked={failureSwingsEnabled}
					onchange={() => onFailureSwingsToggle?.()}
					class="rounded border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] accent-[var(--ui-accent,#2962ff)]"
				/>
				RSI Failure Swings
			</label>
		</div>
	</div>

	<div
		role="tabpanel"
		id="rsi-settings-title-panel-style"
		aria-labelledby="rsi-settings-title-tab-style"
		hidden={activeTab !== 'style'}
		class="space-y-2.5"
	>
		{#if appearanceDisabled}<p>Turn off Night Drive in App Skin to edit appearance.</p>{/if}
		<fieldset disabled={appearanceDisabled} class="min-w-0 space-y-2.5">
			{#each elements as [key, label] (key)}
				{@const item = appearance[key]}
				<ColorSliderRow
					id="rsi-{key}-color"
					{label}
					color={item.color}
					colorLabel="{label} color"
					onColorInput={(color) => {
						if (isValidAppearanceColor(color)) onAppearanceChange?.(key, { ...item, color });
					}}
					value={100 - item.transparency}
					sliderLabel="{label} opacity"
					onValueInput={(opacity) =>
						onAppearanceChange?.(key, { ...item, transparency: 100 - opacity }, true)}
					onValueChange={(opacity) =>
						onAppearanceChange?.(key, { ...item, transparency: 100 - opacity })}
				/>
			{/each}
		</fieldset>
	</div>
</SettingsDialog>
