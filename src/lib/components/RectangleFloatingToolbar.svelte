<script lang="ts">
	import type { RectangleGeometry } from '#lib/chart/drawings.ts';
	import type { RectangleDrawing, RectangleStyle } from '#lib/types/drawings.ts';

	interface Props {
		drawing: RectangleDrawing;
		geometry: RectangleGeometry;
		plotWidth: number;
		plotHeight: number;
		onPreviewStyle: (style: RectangleStyle) => void;
		onCommitStyle: (style: RectangleStyle) => void;
		onDelete: () => void;
		onOpenSettings?: () => void;
	}

	let {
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

	const borderOpacityPct = $derived(Math.round(drawing.style.borderOpacity * 100));
	const fillOpacityPct = $derived(Math.round(drawing.style.fillOpacity * 100));

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function nextStyleWith(patch: Partial<RectangleStyle>): RectangleStyle {
		return {
			...drawing.style,
			...patch
		};
	}

	function handleBorderColorInput(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onPreviewStyle(nextStyleWith({ borderColor: value }));
	}

	function handleBorderColorChange(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onCommitStyle(nextStyleWith({ borderColor: value }));
	}

	function handleBorderOpacityInput(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onPreviewStyle(nextStyleWith({ borderOpacity: opacity }));
	}

	function handleBorderOpacityChange(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onCommitStyle(nextStyleWith({ borderOpacity: opacity }));
	}

	function handleFillColorInput(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onPreviewStyle(nextStyleWith({ fillColor: value }));
	}

	function handleFillColorChange(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onCommitStyle(nextStyleWith({ fillColor: value }));
	}

	function handleFillOpacityInput(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onPreviewStyle(nextStyleWith({ fillOpacity: opacity }));
	}

	function handleFillOpacityChange(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onCommitStyle(nextStyleWith({ fillOpacity: opacity }));
	}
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
	class="rectangle-floating-toolbar absolute z-20 inline-flex w-max items-center gap-2 rounded-md border border-[#363a45] bg-[#1e222d]/95 px-2 py-1 text-xs text-[#d1d4dc] shadow-lg"
	onpointerdown={stopPropagation}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<label class="flex items-center gap-1" title="Border color">
		<span class="text-[10px] font-medium text-[#787b86]">Border</span>
		<input
			type="color"
			data-testid="toolbar-border-color"
			aria-label="Border color"
			value={drawing.style.borderColor}
			oninput={handleBorderColorInput}
			onchange={handleBorderColorChange}
			class="h-5 w-5 cursor-pointer rounded border border-[#363a45] bg-transparent p-0"
		/>
	</label>

	<label class="flex items-center gap-1" title="Border opacity">
		<input
			type="range"
			min="0"
			max="100"
			step="1"
			data-testid="toolbar-border-opacity"
			aria-label="Border opacity"
			value={borderOpacityPct}
			oninput={handleBorderOpacityInput}
			onchange={handleBorderOpacityChange}
			class="h-1.5 w-14 cursor-pointer accent-[#2962ff]"
		/>
		<span
			class="w-7 text-right font-mono text-[10px] text-[#787b86]"
			data-testid="toolbar-border-opacity-value"
		>
			{borderOpacityPct}%
		</span>
	</label>

	<span class="h-4 w-px bg-[#2a2e39]" aria-hidden="true"></span>

	<label class="flex items-center gap-1" title="Fill color">
		<span class="text-[10px] font-medium text-[#787b86]">Fill</span>
		<input
			type="color"
			data-testid="toolbar-fill-color"
			aria-label="Fill color"
			value={drawing.style.fillColor}
			oninput={handleFillColorInput}
			onchange={handleFillColorChange}
			class="h-5 w-5 cursor-pointer rounded border border-[#363a45] bg-transparent p-0"
		/>
	</label>

	<label class="flex items-center gap-1" title="Fill opacity">
		<input
			type="range"
			min="0"
			max="100"
			step="1"
			data-testid="toolbar-fill-opacity"
			aria-label="Fill opacity"
			value={fillOpacityPct}
			oninput={handleFillOpacityInput}
			onchange={handleFillOpacityChange}
			class="h-1.5 w-14 cursor-pointer accent-[#2962ff]"
		/>
		<span
			class="w-7 text-right font-mono text-[10px] text-[#787b86]"
			data-testid="toolbar-fill-opacity-value"
		>
			{fillOpacityPct}%
		</span>
	</label>

	<span class="h-4 w-px bg-[#2a2e39]" aria-hidden="true"></span>

	<button
		type="button"
		data-testid="toolbar-settings-btn"
		aria-label="Rectangle settings"
		title="Settings"
		onclick={() => onOpenSettings?.()}
		class="flex h-6 w-6 items-center justify-center rounded text-[#787b86] transition-colors hover:bg-[#2a2e39] hover:text-[#d1d4dc]"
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
			<circle cx="8" cy="8" r="2.2" />
			<path
				d="M8 2.2v1.3M8 12.5v1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M2.2 8h1.3M12.5 8h1.3M3.9 12.1l.9-.9M11.2 4.8l.9-.9"
			/>
		</svg>
	</button>

	<button
		type="button"
		data-testid="toolbar-delete-btn"
		aria-label="Delete rectangle"
		title="Delete"
		onclick={onDelete}
		class="flex h-6 w-6 items-center justify-center rounded text-[#787b86] transition-colors hover:bg-[#ef5350]/20 hover:text-[#ef5350]"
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

	.rectangle-floating-toolbar input[type='range'] {
		width: 3.5rem;
	}

	.rectangle-floating-toolbar input[type='color'] {
		width: 1.25rem;
		height: 1.25rem;
	}
</style>
