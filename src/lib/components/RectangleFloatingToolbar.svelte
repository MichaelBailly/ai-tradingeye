<script lang="ts">
	import ToolbarProperty from './ToolbarProperty.svelte';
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
	<ToolbarProperty label="Border">
		<input
			disabled={props.locked}
			type="color"
			data-testid="toolbar-border-color"
			aria-label="Border color"
			value={drawing.style.borderColor}
			oninput={styleHandlers.onBorderColorInput}
			onchange={styleHandlers.onBorderColorChange}
		/>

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
	</ToolbarProperty>

	<ToolbarProperty label="Fill">
		<input
			disabled={props.locked}
			type="color"
			data-testid="toolbar-fill-color"
			aria-label="Fill color"
			value={drawing.style.fillColor}
			oninput={styleHandlers.onFillColorInput}
			onchange={styleHandlers.onFillColorChange}
		/>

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
	</ToolbarProperty>
</FloatingDrawingToolbar>
