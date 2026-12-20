<script lang="ts">
	import DrawingLockControl from './DrawingLockControl.svelte';
	import OpacitySlider from './OpacitySlider.svelte';
	import {
		createRectangleStyleHandlers,
		opacityToPercent
	} from '#lib/chart/drawingStyleControls.ts';
	import SettingsGearIcon from './SettingsGearIcon.svelte';
	import type { RectangleGeometry } from '#lib/chart/drawings.ts';
	import type { RectangleDrawing, RectangleStyle } from '#lib/types/drawings.ts';

	interface Props {
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		drawing: RectangleDrawing;
		geometry: RectangleGeometry;
		plotWidth: number;
		plotHeight: number;
		onPreviewStyle: (style: RectangleStyle, deferSave?: boolean) => void;
		onCommitStyle: (style: RectangleStyle) => void;
		onDelete: () => void;
		onOpenSettings?: () => void;
	}

	let {
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		drawing,
		geometry,
		plotWidth,
		plotHeight,
		onPreviewStyle,
		onCommitStyle,
		onDelete,
		onOpenSettings = undefined
	}: Props = $props();

	const EDGE_PADDING = 8;
	const OFFSET_GAP = 10;

	let toolbarWidth = $state(320);
	let toolbarHeight = $state(34);

	const position = $derived.by(() => {
		const maxLeft = Math.max(EDGE_PADDING, plotWidth - toolbarWidth - EDGE_PADDING);
		const rawLeft = (geometry.left + geometry.right) / 2 - toolbarWidth / 2;
		const left = Math.round(Math.min(Math.max(rawLeft, EDGE_PADDING), maxLeft));

		const maxTop = Math.max(EDGE_PADDING, plotHeight - toolbarHeight - EDGE_PADDING);
		const aboveTop = geometry.top - toolbarHeight - OFFSET_GAP;
		const belowTop = geometry.bottom + OFFSET_GAP;
		const preferredTop =
			aboveTop >= EDGE_PADDING ? aboveTop : belowTop <= maxTop ? belowTop : aboveTop;
		const top = Math.round(Math.min(Math.max(preferredTop, EDGE_PADDING), maxTop));

		return { left, top };
	});

	const borderOpacityPct = $derived(opacityToPercent(drawing.style.borderOpacity));
	const fillOpacityPct = $derived(opacityToPercent(drawing.style.fillOpacity));

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	const styleHandlers = createRectangleStyleHandlers({
		getStyle: () => drawing.style,
		onPreviewStyle: (style) => onPreviewStyle(style),
		onCommitStyle: (style) => onCommitStyle(style)
	});
</script>

<div
	bind:clientWidth={toolbarWidth}
	bind:clientHeight={toolbarHeight}
	role="toolbar"
	tabindex="-1"
	aria-label="Rectangle style toolbar"
	data-testid="rectangle-floating-toolbar"
	data-suppress-chart-shortcuts="true"
	style="left: {position.left}px; top: {position.top}px;"
	class="rectangle-floating-toolbar absolute z-20 inline-flex w-max items-center gap-2 rounded-md border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)]/95 px-2 py-1 text-xs text-[var(--ui-text,#d1d4dc)] shadow-lg"
	onpointerdown={stopPropagation}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<label class="flex items-center gap-1" title="Border color">
		<span class="text-[10px] font-medium text-[var(--ui-muted,#787b86)]">Border</span>
		<input
			disabled={locked}
			type="color"
			data-testid="toolbar-border-color"
			aria-label="Border color"
			value={drawing.style.borderColor}
			oninput={styleHandlers.onBorderColorInput}
			onchange={styleHandlers.onBorderColorChange}
			class="h-5 w-5 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-transparent p-0"
		/>
	</label>

	<OpacitySlider
		disabled={locked}
		compact
		label="Border opacity"
		color={drawing.style.borderColor}
		value={borderOpacityPct}
		sliderTestId="toolbar-border-opacity"
		valueTestId="toolbar-border-opacity-value"
		onValueInput={(pct) => onPreviewStyle({ ...drawing.style, borderOpacity: pct / 100 }, true)}
		onValueChange={(pct) => onCommitStyle({ ...drawing.style, borderOpacity: pct / 100 })}
	/>

	<span class="h-4 w-px bg-[var(--ui-divider,#2a2e39)]" aria-hidden="true"></span>

	<label class="flex items-center gap-1" title="Fill color">
		<span class="text-[10px] font-medium text-[var(--ui-muted,#787b86)]">Fill</span>
		<input
			disabled={locked}
			type="color"
			data-testid="toolbar-fill-color"
			aria-label="Fill color"
			value={drawing.style.fillColor}
			oninput={styleHandlers.onFillColorInput}
			onchange={styleHandlers.onFillColorChange}
			class="h-5 w-5 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-transparent p-0"
		/>
	</label>

	<OpacitySlider
		disabled={locked}
		compact
		label="Fill opacity"
		color={drawing.style.fillColor}
		value={fillOpacityPct}
		sliderTestId="toolbar-fill-opacity"
		valueTestId="toolbar-fill-opacity-value"
		onValueInput={(pct) => onPreviewStyle({ ...drawing.style, fillOpacity: pct / 100 }, true)}
		onValueChange={(pct) => onCommitStyle({ ...drawing.style, fillOpacity: pct / 100 })}
	/>

	<span class="h-4 w-px bg-[var(--ui-divider,#2a2e39)]" aria-hidden="true"></span>

	<button
		type="button"
		data-testid="toolbar-settings-btn"
		aria-label="Rectangle settings"
		title="Settings"
		onclick={() => onOpenSettings?.()}
		class="flex h-6 w-6 items-center justify-center rounded text-[var(--ui-muted,#787b86)] transition-colors hover:bg-[var(--ui-divider,#2a2e39)] hover:text-[var(--ui-text,#d1d4dc)]"
	>
		<SettingsGearIcon />
	</button>

	<button
		disabled={locked}
		type="button"
		data-testid="toolbar-delete-btn"
		aria-label="Delete rectangle"
		title="Delete"
		onclick={onDelete}
		class="flex h-6 w-6 items-center justify-center rounded text-[var(--ui-muted,#787b86)] transition-colors hover:bg-[#ef5350]/20 hover:text-[#ef5350]"
	>
		<svg
			width="14"
			height="14"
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
	<DrawingLockControl {locked} {lockAllDrawings} onToggle={onToggleLock} />
</div>

<style>
	.rectangle-floating-toolbar {
		position: absolute;
		z-index: 20;
		display: inline-flex;
		width: max-content;
		align-items: center;
		gap: 0.5rem;
		white-space: nowrap;
	}

	.rectangle-floating-toolbar input[type='color'] {
		width: 1.25rem;
		height: 1.25rem;
	}
</style>
