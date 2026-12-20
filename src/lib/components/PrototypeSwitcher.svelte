<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';

	let { names, current }: { names: Record<string, string>; current: string } = $props();

	function cycle(step: number) {
		const keys = Object.keys(names);
		const url = new URL(page.url.href);
		url.searchParams.set(
			'variant',
			keys[(keys.indexOf(current) + step + keys.length) % keys.length]
		);
		// The current URL already includes the configured base path.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(url, { replace: true, reset: false });
	}
	function navigate(event: KeyboardEvent) {
		if (
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.defaultPrevented ||
			document.querySelector('[role="dialog"]') ||
			(event.target instanceof HTMLElement &&
				(event.target.isContentEditable || event.target.closest('input,textarea,select')))
		)
			return;
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			event.preventDefault();
			cycle(event.key === 'ArrowLeft' ? -1 : 1);
		}
	}
</script>

<svelte:window onkeydown={navigate} />
<nav aria-label="Prototype skins" data-suppress-chart-shortcuts="true">
	<button aria-label="Previous skin" onclick={() => cycle(-1)}>←</button>
	<span aria-live="polite">{current} / {names[current]}</span>
	<button aria-label="Next skin" onclick={() => cycle(1)}>→</button>
</nav>

<style>
	nav {
		position: fixed;
		bottom: 2px;
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		align-items: center;
		background: #f6f5ff;
		color: #151126;
		border-radius: 20px;
		box-shadow: 0 2px 18px #0009;
		font: bold 12px monospace;
		z-index: 20;
	}
	span {
		min-width: 134px;
		text-align: center;
	}
	button {
		width: 36px;
		font: 18px/28px system-ui;
		border-radius: 20px;
	}
	button:hover {
		background: #ccc8ec;
	}
</style>
