<script lang="ts">
	import './layout.css';

	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<svelte:head>
	<title>ai-tradingeye</title>
</svelte:head>

<div class="h-screen w-screen overflow-hidden bg-[#131722] text-[#d1d4dc]">
	{@render children()}
</div>
