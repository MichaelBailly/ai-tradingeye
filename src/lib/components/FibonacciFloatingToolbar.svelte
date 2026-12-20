<script lang="ts">
	import DrawingLockControl from './DrawingLockControl.svelte';
	import SettingsGearIcon from './SettingsGearIcon.svelte';
	import type { DrawingGeometry } from '#lib/chart/drawings.ts';
	import type {
		FibonacciRetracementDrawing,
		FibonacciRetracementStyle
	} from '#lib/types/drawings.ts';

	interface Props {
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		drawing: FibonacciRetracementDrawing;
		geometry: DrawingGeometry;
		plotWidth: number;
		plotHeight: number;
		onCommitStyle: (style: FibonacciRetracementStyle) => void;
		onDelete: () => void;
		onOpenSettings: () => void;
	}
	let {
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		drawing,
		geometry,
		plotWidth,
		plotHeight,
		onCommitStyle,
		onDelete,
		onOpenSettings
	}: Props = $props();
	let toolbarWidth = $state(180);
	let toolbarHeight = $state(34);
	const position = $derived.by(() => {
		const left = Math.max(
			0,
			Math.min(
				plotWidth - toolbarWidth - 8,
				Math.max(8, (geometry.left + geometry.right - toolbarWidth) / 2)
			)
		);
		const above = geometry.top - toolbarHeight - 10;
		const preferredTop = above >= 8 ? above : geometry.bottom + 10;
		const top = Math.max(0, Math.min(plotHeight - toolbarHeight - 8, Math.max(8, preferredTop)));
		return { left, top };
	});
	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}
</script>

<div
	role="toolbar"
	tabindex="-1"
	aria-label="Fibonacci Retracement toolbar"
	data-testid="fibonacci-floating-toolbar"
	data-suppress-chart-shortcuts="true"
	bind:offsetWidth={toolbarWidth}
	bind:offsetHeight={toolbarHeight}
	style="left: {position.left}px; top: {position.top}px; max-width: {plotWidth}px; max-height: {plotHeight}px;"
	class="absolute z-20 inline-flex w-max items-center gap-2 overflow-auto rounded-md border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)]/95 px-2 py-1 text-xs text-[var(--ui-text,#d1d4dc)] shadow-lg"
	onpointerdown={stopPropagation}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<button
		disabled={locked}
		type="button"
		aria-label="Extend Right"
		aria-pressed={drawing.style.extendRight}
		class="shrink-0 rounded px-2 py-1 hover:bg-[var(--ui-divider,#2a2e39)] aria-pressed:bg-[var(--ui-accent,#2962ff)]"
		onclick={() => onCommitStyle({ ...drawing.style, extendRight: !drawing.style.extendRight })}
	>
		Extend Right
	</button>
	<button
		type="button"
		aria-label="Fibonacci Retracement Settings"
		title="Settings"
		onclick={onOpenSettings}
		class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ui-muted,#787b86)] transition-colors hover:bg-[var(--ui-divider,#2a2e39)] hover:text-[var(--ui-text,#d1d4dc)]"
	>
		<SettingsGearIcon />
	</button>
	<button
		disabled={locked}
		type="button"
		aria-label="Delete Fibonacci Retracement"
		class="shrink-0 rounded px-2 py-1 hover:bg-[#ef5350]/20 hover:text-[#ef5350]"
		onclick={onDelete}
	>
		Delete
	</button>
	<DrawingLockControl {locked} {lockAllDrawings} onToggle={onToggleLock} />
</div>
