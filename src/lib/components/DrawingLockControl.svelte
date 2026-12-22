<script lang="ts">
	import { drawingLockLabel, drawingLockTooltip } from './drawingLockCopy.ts';
	import LockIcon from './LockIcon.svelte';
	let {
		locked,
		lockAllDrawings = false,
		onToggle
	}: { locked: boolean; lockAllDrawings?: boolean; onToggle: () => void } = $props();
</script>

<span title={drawingLockTooltip(locked, lockAllDrawings)}>
	<button
		type="button"
		aria-label={drawingLockLabel(locked)}
		aria-pressed={locked}
		disabled={lockAllDrawings}
		onclick={onToggle}
		class="flex h-7 items-center gap-1 rounded px-2 text-xs text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)] disabled:opacity-50"
	>
		<LockIcon {locked} /><span>{locked ? 'Locked' : 'Lock'}</span>
	</button>
</span>
