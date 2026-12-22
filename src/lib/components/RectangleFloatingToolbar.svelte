<script lang="ts">
	import FloatingDrawingToolbar, {
		type FloatingToolbarProps
	} from './FloatingDrawingToolbar.svelte';
	import OpacitySlider from './OpacitySlider.svelte';
	import {
		createRectangleStyleHandlers,
		opacityToPercent
	} from '#lib/chart/drawingStyleControls.ts';

	import type { RectangleDrawing, RectangleStyle } from '#lib/types/drawings.ts';

	interface Props extends FloatingToolbarProps {
		drawing: RectangleDrawing;
		onPreviewStyle: (style: RectangleStyle, deferSave?: boolean) => void;
		onCommitStyle: (style: RectangleStyle) => void;
	}
	let { drawing, onCommitStyle, onPreviewStyle, ...props }: Props = $props();
	const borderOpacityPct = $derived(opacityToPercent(drawing.style.borderOpacity));
	const fillOpacityPct = $derived(opacityToPercent(drawing.style.fillOpacity));

	const styleHandlers = createRectangleStyleHandlers({
		getStyle: () => drawing.style,
		onPreviewStyle: (style) => onPreviewStyle(style),
		onCommitStyle: (style) => onCommitStyle(style)
	});
</script>

<FloatingDrawingToolbar name="Rectangle" kind="rectangle" {...props}>
	<label class="flex items-center gap-1" title="Border color">
		<span class="text-[10px] font-medium text-[var(--ui-muted,#787b86)]">Border</span>
		<input
			disabled={props.locked}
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
		disabled={props.locked}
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
			disabled={props.locked}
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
		disabled={props.locked}
		compact
		label="Fill opacity"
		color={drawing.style.fillColor}
		value={fillOpacityPct}
		sliderTestId="toolbar-fill-opacity"
		valueTestId="toolbar-fill-opacity-value"
		onValueInput={(pct) => onPreviewStyle({ ...drawing.style, fillOpacity: pct / 100 }, true)}
		onValueChange={(pct) => onCommitStyle({ ...drawing.style, fillOpacity: pct / 100 })}
	/>
</FloatingDrawingToolbar>
