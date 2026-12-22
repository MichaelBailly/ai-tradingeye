<script lang="ts">
	import type { Snippet } from 'svelte';
	let { label, children }: { label: string; children: Snippet } = $props();
</script>

<div role="group" aria-label={label} class="flex items-center gap-1">
	<span class="text-[10px] font-medium text-[var(--ui-muted,#787b86)]">{label}</span>
	{@render children()}
</div>

<style>
	div:not(:first-child) {
		border-left: 1px solid var(--ui-divider, #2a2e39);
		padding-left: 4px;
	}
	div :global(input[type='color']) {
		width: 20px;
		height: 20px;
		cursor: pointer;
		border: 1px solid var(--ui-border, #363a45);
		border-radius: 4px;
		background: transparent;
		padding: 0;
	}
</style>
