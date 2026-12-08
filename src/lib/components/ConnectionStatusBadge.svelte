<script lang="ts">
	import type { ConnectionStatus } from '#lib/types/market.ts';

	interface Props {
		status: ConnectionStatus;
		error?: string | null;
	}

	let { status, error = null }: Props = $props();

	const label = $derived(
		status === 'live' ? 'Live' : status === 'reconnecting' ? 'Reconnecting' : 'Stale'
	);

	const tooltip = $derived(
		status === 'live'
			? 'Connected to Kraken live stream'
			: status === 'reconnecting'
				? 'Reconnecting to Kraken live stream…'
				: (error ?? 'Serving cached SQLite data')
	);
</script>

<span
	data-testid="connection-status"
	data-status={status}
	title={tooltip}
	class="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors {status ===
	'live'
		? 'text-[#787b86]'
		: status === 'reconnecting'
			? 'bg-amber-500/15 text-amber-300'
			: 'bg-rose-500/15 text-rose-300'}"
>
	<span
		class="h-1.5 w-1.5 rounded-full {status === 'live'
			? 'bg-[#26a69a]'
			: status === 'reconnecting'
				? 'animate-pulse bg-amber-400'
				: 'bg-rose-400'}"
	></span>
	{label}
</span>
