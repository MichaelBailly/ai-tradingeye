<script lang="ts">
	// Throwaway question: which of three ?variant= skins keeps / dense and legible?
	import { prefersReducedMotion } from 'svelte/motion';
	import DesktopChartPage from '#lib/components/DesktopChartPage.svelte';
	import PrototypeSwitcher from '#lib/components/PrototypeSwitcher.svelte';
	import { skins, transport, preferencesFor } from './groovePrototype.ts';
	import './groovePrototype.css';
	let { variant }: { variant: string } = $props();
	let moving = $derived(!prefersReducedMotion.current);
	const names = { A: 'Night Drive', B: 'Acid Circuit', C: 'Tape Deck' };
	const key = $derived(variant === 'B' || variant === 'C' ? variant : 'A');
	const palette = $derived(skins[key]);
	const noop = () => Promise.resolve();
	const unavailable = () => Promise.reject(new Error('Unavailable in this prototype'));
</script>

<div
	class={['groove', { moving }]}
	data-skin={key}
	style:--up={palette[0]}
	style:--down={palette[1]}
	style:--base={palette[2]}
	style:--accent={palette[4]}
	style:--edge={palette[5]}
>
	{#key key}
		<DesktopChartPage
			{transport}
			loadPreferences={() => Promise.resolve({ preferences: preferencesFor(key), warning: null })}
			savePreferences={noop}
			createLiveClient={() => ({
				connect: noop,
				subscribe: noop,
				disconnect: noop,
				getStatus: () => 'stale'
			})}
			drawingPersistence={{ create: noop, update: noop, delete: noop }}
			drawingTemplates={{
				list: () => Promise.resolve([]),
				create: unavailable,
				rename: unavailable,
				overwrite: unavailable,
				delete: noop
			}}
			onOpenProviderSettings={() => undefined}
		/>
	{/key}
	<div class="identity" aria-hidden="true">
		<svg
			width="40"
			height="24"
			viewBox="0 0 40 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2.6"
		>
			<path d="M1 12Q20 -8 39 12Q20 32 1 12Z" />
			<path d="M8 12H14L18 6L22 18L26 12H32" stroke="var(--down)" />
		</svg>
		TradingEye
	</div>
	{#if key === 'A'}
		<div class="horizon" aria-hidden="true"><i></i></div>
	{:else if key === 'C'}
		<div class="meters" aria-hidden="true">
			{#each [0, 1] as channel (channel)}
				<div>
					{#each Array(20).keys() as i (i)}
						<i style:animation-delay={-(i * 0.13 + channel * 0.3) + 's'}></i>
					{/each}
				</div>
			{/each}
		</div>
	{/if}
	<PrototypeSwitcher bind:moving {names} current={key} />
</div>
