<script lang="ts">
	interface Props {
		id: string;
		label: string;
		value: string;
		inputmode?: 'numeric' | 'decimal' | 'text';
		oninput: (event: Event) => void;
		error?: string;
		invalid?: boolean;
		hint?: string;
		helpId?: string;
		showHelp?: boolean;
		placeholder?: string;
	}

	let {
		id,
		label,
		value,
		inputmode = 'text',
		oninput,
		error = '',
		invalid = undefined,
		hint = '',
		helpId = undefined,
		showHelp = true,
		placeholder = undefined
	}: Props = $props();

	const resolvedHelpId = $derived(helpId ?? `${id}-help`);
	const isInvalid = $derived(invalid ?? Boolean(error));
</script>

<div class="space-y-1">
	<label for={id} class="block text-xs text-[#d1d4dc]">{label}</label>
	<input
		{id}
		type="text"
		{inputmode}
		{value}
		{placeholder}
		{oninput}
		aria-invalid={isInvalid ? 'true' : undefined}
		aria-describedby={showHelp || helpId ? resolvedHelpId : undefined}
		class="w-full rounded border bg-[#131722] px-2 py-1 text-xs text-white transition-colors focus:outline-none {isInvalid
			? 'border-[#ef5350] focus:border-[#ef5350]'
			: 'border-[#363a45] focus:border-[#2962ff]'}"
	/>
	{#if showHelp}
		<p id={resolvedHelpId} class="text-[11px] {error ? 'text-[#ef5350]' : 'text-[#787b86]'}">
			{#if error}<span role="alert">{error}</span>{:else}{hint}{/if}
		</p>
	{/if}
</div>
