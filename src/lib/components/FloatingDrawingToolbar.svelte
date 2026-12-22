<script module lang="ts">
	import type { DrawingGeometry } from '#lib/chart/drawings.ts';
	export interface FloatingToolbarProps {
		geometry: DrawingGeometry;
		plotWidth: number;
		plotHeight: number;
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		onOpenSettings?: () => void;
		onDelete: () => void;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	import ToolbarAction from './ToolbarAction.svelte';
	let {
		name,
		kind,
		geometry,
		plotWidth,
		plotHeight,
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		onOpenSettings = () => {},
		onDelete,
		children
	}: FloatingToolbarProps & { name: string; kind: string; children?: Snippet } = $props();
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
	aria-label="{name} toolbar"
	data-testid="{kind}-floating-toolbar"
	data-suppress-chart-shortcuts="true"
	bind:offsetWidth={toolbarWidth}
	bind:offsetHeight={toolbarHeight}
	style="left: {position.left}px; top: {position.top}px; max-width: {Math.max(
		0,
		plotWidth - 16
	)}px; max-height: {plotHeight}px;"
	class="absolute z-20 inline-flex w-max items-center gap-1 rounded-md border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)]/95 px-2 py-1 text-xs whitespace-nowrap text-[var(--ui-text,#d1d4dc)] shadow-lg"
	onpointerdown={stopPropagation}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	{#if children}
		<div data-testid="drawing-specific-controls" class="min-w-0 overflow-x-auto overscroll-contain">
			<div class="flex w-max items-center gap-1 p-1">
				{@render children()}
			</div>
		</div>
		<span class="h-4 w-px shrink-0 bg-[var(--ui-divider,#2a2e39)]" aria-hidden="true"></span>
	{/if}
	<ToolbarAction
		icon="settings"
		accessibleName="{name} Settings"
		tooltip="Settings"
		testId="toolbar-settings-btn"
		onclick={onOpenSettings}
	/>
	<ToolbarAction
		icon="lock"
		accessibleName={locked ? 'Unlock Drawing' : 'Lock Drawing'}
		tooltip={lockAllDrawings
			? 'All Drawings are locked in the left toolbar. Turn off Lock All Drawings to change this lock.'
			: undefined}
		pressed={locked}
		disabled={lockAllDrawings}
		onclick={onToggleLock}
	/>
	<ToolbarAction
		icon="delete"
		accessibleName="Delete {name}"
		tooltip="Delete"
		testId="toolbar-delete-btn"
		disabled={locked}
		onclick={onDelete}
	/>
</div>
