<script lang="ts">
	import ToolbarAction from './ToolbarAction.svelte';
	import FloatingDrawingToolbar, {
		type FloatingToolbarProps
	} from './FloatingDrawingToolbar.svelte';

	import type {
		FibonacciRetracementDrawing,
		FibonacciRetracementStyle
	} from '#lib/types/drawings.ts';

	interface Props extends FloatingToolbarProps {
		drawing: FibonacciRetracementDrawing;
		onCommitStyle: (style: FibonacciRetracementStyle) => void;
	}
	let { drawing, onCommitStyle, ...props }: Props = $props();
</script>

<FloatingDrawingToolbar name="Fibonacci Retracement" kind="fibonacci" {...props}>
	<ToolbarAction
		label="Extend Right"
		disabled={props.locked}
		pressed={drawing.style.extendRight}
		onclick={() => onCommitStyle({ ...drawing.style, extendRight: !drawing.style.extendRight })}
	/>
</FloatingDrawingToolbar>
