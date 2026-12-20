<script lang="ts">
	import type { ConnectionStatus } from '#lib/types/market.ts';

	interface Props {
		status: ConnectionStatus;
		error?: string | null;
	}

	let { status, error = null }: Props = $props();

	interface StatusMeta {
		label: string;
		tooltip: string;
		badgeClass: string;
		dotClass: string;
	}

	const STATUS_META: Record<ConnectionStatus, StatusMeta> = {
		live: {
			label: 'Live',
			tooltip: 'Connected to live stream',
			badgeClass: 'text-[var(--ui-muted,#787b86)]',
			dotClass: 'bg-[#26a69a]'
		},
		delayed: {
			label: 'Delayed 15m',
			tooltip: 'Streaming 15-minute delayed US market data',
			badgeClass: 'bg-sky-500/15 text-sky-300',
			dotClass: 'bg-sky-400'
		},
		market_closed: {
			label: 'Market Closed',
			tooltip: 'US equity market is currently closed',
			badgeClass: 'bg-[var(--ui-divider,#2a2e39)] text-[var(--ui-muted,#787b86)]',
			dotClass: 'bg-[var(--ui-muted,#787b86)]'
		},
		reconnecting: {
			label: 'Reconnecting',
			tooltip: 'Reconnecting to live stream…',
			badgeClass: 'bg-amber-500/15 text-amber-300',
			dotClass: 'animate-pulse bg-amber-400'
		},
		stale: {
			label: 'Stale',
			tooltip: 'Serving cached SQLite data',
			badgeClass: 'bg-rose-500/15 text-rose-300',
			dotClass: 'bg-rose-400'
		}
	};

	const meta = $derived(STATUS_META[status]);
	const tooltip = $derived(status === 'stale' && error ? error : meta.tooltip);
</script>

<span
	data-testid="connection-status"
	data-status={status}
	title={tooltip}
	class="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors {meta.badgeClass}"
>
	<span class="h-1.5 w-1.5 rounded-full {meta.dotClass}"></span>
	{meta.label}
</span>
