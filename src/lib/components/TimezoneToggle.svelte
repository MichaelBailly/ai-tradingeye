<script lang="ts">
	import { onMount } from 'svelte';
	import {
		loadTimezonePreference,
		saveTimezonePreference,
		type TimezoneMode
	} from '#lib/chart/timezone.ts';

	interface Props {
		value?: TimezoneMode;
		persist?: boolean;
		onchange?: (mode: TimezoneMode) => void;
	}

	let { value = $bindable<TimezoneMode>('local'), persist = true, onchange }: Props = $props();

	onMount(() => {
		if (!persist) return;
		const saved = loadTimezonePreference();
		value = saved;
		onchange?.(saved);
	});

	function select(mode: TimezoneMode): void {
		if (value === mode) return;
		value = mode;
		if (persist) {
			saveTimezonePreference(mode);
		}
		onchange?.(mode);
	}
</script>

<div
	class="inline-flex items-center rounded border border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] p-0.5 text-xs"
	role="group"
	aria-label="Timezone display"
	data-testid="timezone-toggle"
>
	<button
		type="button"
		data-testid="tz-local"
		aria-pressed={value === 'local'}
		onclick={() => select('local')}
		class="rounded px-2 py-0.5 font-medium transition-colors {value === 'local'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		Local
	</button>
	<button
		type="button"
		data-testid="tz-utc"
		aria-pressed={value === 'utc'}
		onclick={() => select('utc')}
		class="rounded px-2 py-0.5 font-medium transition-colors {value === 'utc'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		UTC
	</button>
</div>
