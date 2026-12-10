<script lang="ts">
	import { untrack } from 'svelte';
	import {
		isValidAppearanceColor,
		isValidTransparency,
		type IndicatorElementAppearance
	} from '#lib/indicators/appearance.ts';

	interface Props {
		id: string;
		label: string;
		appearance: IndicatorElementAppearance;
		onChange: (appearance: IndicatorElementAppearance) => void;
	}
	let { id, label, appearance, onChange }: Props = $props();
	let transparencyInput = $state(untrack(() => String(appearance.transparency)));
	let error = $state('');

	function changeTransparency(event: Event): void {
		transparencyInput = (event.currentTarget as HTMLInputElement).value;
		const transparency = Number(transparencyInput);
		if (!transparencyInput.trim() || !isValidTransparency(transparency)) {
			error = 'Enter a percentage from 0 to 100.';
			return;
		}
		error = '';
		onChange({ ...appearance, transparency });
	}
</script>

<fieldset class="space-y-2 border-t border-[#2a2e39] pt-3">
	<legend class="px-1 font-medium">{label}</legend>
	<div class="flex items-center gap-3">
		<label for="{id}-color">Color</label>
		<input
			id="{id}-color"
			type="color"
			aria-label="{label} color"
			value={appearance.color}
			oninput={(event) => {
				const color = event.currentTarget.value;
				if (isValidAppearanceColor(color)) onChange({ ...appearance, color });
			}}
			class="h-7 w-10 cursor-pointer rounded border border-[#363a45] bg-[#131722]"
		/>
		<label for="{id}-transparency" class="ml-auto">Transparency (%)</label>
		<input
			id="{id}-transparency"
			type="text"
			inputmode="decimal"
			aria-label="{label} transparency (%)"
			aria-invalid={error ? 'true' : undefined}
			aria-describedby="{id}-help"
			value={transparencyInput}
			oninput={changeTransparency}
			class="w-16 rounded border border-[#363a45] bg-[#131722] px-2 py-1"
		/>
	</div>
	<input
		type="range"
		min="0"
		max="100"
		step="any"
		aria-label="{label} transparency"
		aria-describedby="{id}-help"
		value={appearance.transparency}
		oninput={changeTransparency}
		class="w-full"
	/>
	<p id="{id}-help" class="text-[#b2b5be]">
		{#if error}<span role="alert">{error}</span>{:else}0% visible · 100% invisible{/if}
	</p>
</fieldset>
