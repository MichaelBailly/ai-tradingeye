<script lang="ts">
	let { locked = true }: { locked?: boolean } = $props();
</script>

<svg
	width="16"
	height="16"
	viewBox="0 0 16 16"
	fill="none"
	stroke="currentColor"
	stroke-width="1.4"
	aria-hidden="true"
>
	<rect x="3" y="7" width="10" height="7" rx="1" />
	<path d={locked ? 'M5 7V4a3 3 0 0 1 6 0v3' : 'M5 7V4a3 3 0 0 1 6 0'} />
</svg>
