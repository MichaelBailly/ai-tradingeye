<script lang="ts">
	import FloatingDrawingToolbar, {
		type FloatingToolbarProps
	} from './FloatingDrawingToolbar.svelte';

	let props: FloatingToolbarProps = $props();
</script>

<FloatingDrawingToolbar name="Ray" kind="ray" {...props} />
