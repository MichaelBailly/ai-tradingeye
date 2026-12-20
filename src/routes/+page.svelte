<script lang="ts">
	import { page } from '$app/state';
	import DesktopChartPage from '#lib/components/DesktopChartPage.svelte';
	import GroovePrototype from './GroovePrototype.svelte';
	const variant = $derived(page.url.searchParams.get('variant'));
</script>

{#if import.meta.env.DEV && variant}
	<GroovePrototype {variant} />
{:else}
	<DesktopChartPage />
{/if}
