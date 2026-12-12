<script lang="ts">
	import type { ConnectionStatus } from '#lib/types/market.ts';

	interface Props {
		status: ConnectionStatus;
		error?: string | null;
	}

	let { status, error = null }: Props = $props();

	const label = $derived.by(() => {
		switch (status) {
			case 'live':
				return 'Live';
			case 'delayed':
				return 'Delayed 15m';
			case 'market_closed':
				return 'Market Closed';
			case 'reconnecting':
				return 'Reconnecting';
			case 'stale':
				return 'Stale';
		}
	});

	const tooltip = $derived.by(() => {
		switch (status) {
			case 'live':
				return 'Connected to live stream';
			case 'delayed':
				return 'Streaming 15-minute delayed US market data';
			case 'market_closed':
				return 'US equity market is currently closed';
			case 'reconnecting':
				return 'Reconnecting to live stream…';
			case 'stale':
				return error ?? 'Serving cached SQLite data';
		}
	});

	const badgeClass = $derived.by(() => {
		switch (status) {
			case 'live':
				return 'text-[#787b86]';
			case 'delayed':
				return 'bg-sky-500/15 text-sky-300';
			case 'market_closed':
				return 'bg-[#2a2e39] text-[#787b86]';
			case 'reconnecting':
				return 'bg-amber-500/15 text-amber-300';
			case 'stale':
				return 'bg-rose-500/15 text-rose-300';
		}
	});

	const dotClass = $derived.by(() => {
		switch (status) {
			case 'live':
				return 'bg-[#26a69a]';
			case 'delayed':
				return 'bg-sky-400';
			case 'market_closed':
				return 'bg-[#787b86]';
			case 'reconnecting':
				return 'animate-pulse bg-amber-400';
			case 'stale':
				return 'bg-rose-400';
		}
	});
</script>

<span
	data-testid="connection-status"
	data-status={status}
	title={tooltip}
	class="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors {badgeClass}"
>
	<span class="h-1.5 w-1.5 rounded-full {dotClass}"></span>
	{label}
</span>
