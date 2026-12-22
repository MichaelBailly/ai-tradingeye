<script lang="ts">
	import LockIcon from './LockIcon.svelte';
	let {
		locked,
		lockAllDrawings = false,
		toolbar = false,
		onToggle
	}: {
		toolbar?: boolean;
		locked: boolean;
		lockAllDrawings?: boolean;
		onToggle: () => void;
	} = $props();
</script>

<span
	title={lockAllDrawings
		? 'All Drawings are locked in the left toolbar. Turn off Lock All Drawings to change this lock.'
		: locked
			? 'Unlock Drawing'
			: 'Lock Drawing'}
>
	<button
		type="button"
		aria-label={locked ? 'Unlock Drawing' : 'Lock Drawing'}
		aria-pressed={locked}
		disabled={lockAllDrawings}
		onclick={onToggle}
		class={toolbar
			? 'toolbar-action'
			: 'flex h-7 items-center gap-1 rounded px-2 text-xs text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)] disabled:opacity-50'}
	>
		<LockIcon {locked} />{#if !toolbar}<span>{locked ? 'Locked' : 'Lock'}</span>{/if}
	</button>
</span>
