<script lang="ts">
	import FloatingDrawingToolbar, {
		type FloatingToolbarProps
	} from './FloatingDrawingToolbar.svelte';

	interface Props extends FloatingToolbarProps {
		onOpenSettings: () => void;
	}
	let { onOpenSettings, ...props }: Props = $props();
</script>

<FloatingDrawingToolbar
	name="Horizontal Line"
	kind="horizontal-line"
	{onOpenSettings}
	{...props}
/>
