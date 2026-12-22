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

	import DrawingLockControl from './DrawingLockControl.svelte';
	import SettingsGearIcon from './SettingsGearIcon.svelte';
	let {
		name,
		kind,
		geometry,
		plotWidth,
		plotHeight,
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		onOpenSettings,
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
	<button
		type="button"
		class="toolbar-action"
		data-testid="toolbar-settings-btn"
		aria-label="{name} Settings"
		title="Settings"
		onclick={onOpenSettings}
	>
		<SettingsGearIcon />
	</button>
	<DrawingLockControl toolbar {locked} {lockAllDrawings} onToggle={onToggleLock} />
	<button
		type="button"
		class="toolbar-action delete"
		data-testid="toolbar-delete-btn"
		aria-label="Delete {name}"
		title="Delete"
		disabled={locked}
		onclick={onDelete}
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.4"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.5 8.5h5l.5-8.5" />
		</svg>
	</button>
</div>

<style>
	[role='toolbar'] :global(.toolbar-action) {
		display: flex;
		align-items: center;
		justify-content: center;
		flex: none;
		height: 28px;
		min-width: 28px;
		border-radius: 4px;
		color: var(--ui-text, #d1d4dc);
	}
	[role='toolbar'] :global(.toolbar-action svg) {
		width: 16px;
		height: 16px;
	}
	[role='toolbar'] :global(.toolbar-action:enabled:where(:hover, :focus-visible)) {
		background: var(--ui-divider, #2a2e39);
	}
	[role='toolbar'] :global(.toolbar-action[aria-pressed='true']) {
		background: var(--ui-accent, #2962ff);
		color: white;
	}
	[role='toolbar'] :global(.toolbar-action:disabled) {
		opacity: 0.5;
	}
	[role='toolbar'] button.delete:enabled:is(:hover, :focus-visible) {
		color: #ef5350;
		background: #ef535033;
	}
</style>
