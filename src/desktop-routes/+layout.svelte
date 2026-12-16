<script lang="ts">
	import '../routes/layout.css';
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	if (import.meta.env.VITE_TAURI_E2E === '1') {
		onMount(() => {
			void import('@wdio/tauri-plugin');
		});
	}
</script>

<svelte:head>
	<title>ai-tradingeye</title>
</svelte:head>

<div class="h-screen w-screen overflow-hidden bg-[#131722] text-[#d1d4dc]">
	{@render children()}
</div>
