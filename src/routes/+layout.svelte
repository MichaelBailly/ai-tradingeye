<script lang="ts">
	import './layout.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Crypto Chart Viewer</title>
</svelte:head>

<div class="h-screen w-screen overflow-hidden bg-[#131722] text-[#d1d4dc]">
	{@render children()}
</div>
