<script lang="ts">
	import { DEFAULT_APPLIED_INDICATOR_SETTINGS } from '#lib/indicators/appliedSettings.ts';
	import { isValidBollingerLength, isValidBollingerMultiplier } from '#lib/indicators/settings.ts';
	import SettingsDialog from './SettingsDialog.svelte';
	import SettingsField from './SettingsField.svelte';

	interface Props {
		length: number;
		multiplier: number;
		onMultiplierChange: (multiplier: number) => void;
		onLengthChange: (length: number) => void;
		onReset?: () => void;
		onClose: () => void;
	}

	let { length, multiplier, onLengthChange, onMultiplierChange, onReset, onClose }: Props =
		$props();

	const appliedLength = $derived(length);
	const appliedMultiplier = $derived(multiplier);
	let lengthInput = $derived(String(appliedLength));
	let error = $derived((void appliedLength, ''));
	let multiplierInput = $derived(String(appliedMultiplier));
	let multiplierError = $derived((void appliedMultiplier, ''));

	function handleReset(): void {
		onReset?.();
		lengthInput = String(DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger.length);
		multiplierInput = String(DEFAULT_APPLIED_INDICATOR_SETTINGS.bollinger.multiplier);
		error = '';
		multiplierError = '';
	}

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
</script>

<SettingsDialog
	title="Bollinger Bands Settings"
	titleId="bollinger-settings-title"
	closeLabel="Close Bollinger Bands Settings"
	backdropTestId="bollinger-settings-backdrop"
	modalTestId="bollinger-settings-modal"
	size="sm"
	onReset={onReset ? handleReset : undefined}
	{onClose}
>
	<div class="space-y-3">
		<SettingsField
			id="bollinger-length"
			label="Bollinger Bands length"
			inputmode="numeric"
			value={lengthInput}
			oninput={handleInput}
			{error}
			hint="Whole numbers from 2 to 500."
		/>
		<SettingsField
			id="bollinger-multiplier"
			label="Bollinger Bands multiplier"
			inputmode="decimal"
			value={multiplierInput}
			oninput={handleMultiplierInput}
			error={multiplierError}
			hint="0.1 to 10 in increments of 0.1."
		/>
	</div>
</SettingsDialog>
