<script lang="ts">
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
	<button
		disabled={props.locked}
		type="button"
		aria-label="Extend Right"
		aria-pressed={drawing.style.extendRight}
		class="toolbar-action px-2"
		onclick={() => onCommitStyle({ ...drawing.style, extendRight: !drawing.style.extendRight })}
	>
		Extend Right
	</button>
</FloatingDrawingToolbar>
