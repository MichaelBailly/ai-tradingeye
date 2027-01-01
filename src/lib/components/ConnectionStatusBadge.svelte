<script lang="ts">
	import type { ConstituentFeedStatus } from '#lib/market/session.ts';
	import type { ConnectionStatus } from '#lib/types/market.ts';

	interface Props {
		status: ConnectionStatus;
		error?: string | null;
		constituents?: readonly ConstituentFeedStatus[];
	}

	let { status, error = null, constituents = [] }: Props = $props();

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

	let open = $state(false);
	let rootEl: HTMLDivElement | undefined = $state();

	const hasConstituents = $derived(constituents.length > 0);
	const meta = $derived(STATUS_META[status]);
	const tooltip = $derived(status === 'stale' && error ? error : meta.tooltip);

	function handleGlobalPointerDown(event: PointerEvent): void {
		if (!open) return;
		if (event.target instanceof Node && rootEl?.contains(event.target)) return;
		open = false;
	}

	function handleGlobalKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && open) {
			event.preventDefault();
			open = false;
		}
	}
</script>

<svelte:window onpointerdown={handleGlobalPointerDown} onkeydown={handleGlobalKeydown} />

{#if hasConstituents}
	<div bind:this={rootEl} class="relative inline-flex items-center">
		<button
			type="button"
			data-testid="connection-status"
			data-status={status}
			title={tooltip}
			aria-haspopup="true"
			aria-expanded={open}
			aria-controls="constituent-status-popover"
			onclick={() => (open = !open)}
			class="inline-flex cursor-pointer items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors hover:brightness-110 focus-visible:outline-1 focus-visible:outline-[var(--ui-accent,#2962ff)] {meta.badgeClass}"
		>
			<span class="h-1.5 w-1.5 rounded-full {meta.dotClass}"></span>
			{meta.label}
			<svg
				aria-hidden="true"
				viewBox="0 0 16 16"
				class="h-3 w-3 opacity-75 transition-transform {open ? 'rotate-180' : ''}"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="m4 6 4 4 4-4" />
			</svg>
		</button>

		{#if open}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				id="constituent-status-popover"
				data-testid="constituent-status-popover"
				data-suppress-chart-shortcuts="true"
				onpointerdown={(e) => e.stopPropagation()}
				onmousedown={(e) => e.stopPropagation()}
				onwheel={(e) => e.stopPropagation()}
				class="absolute top-full right-0 z-50 mt-1.5 w-72 overflow-hidden rounded-md border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] shadow-2xl"
			>
				<div
					class="border-b border-[var(--ui-divider,#2a2e39)] px-3 py-2 text-[10px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
				>
					Constituent feeds
				</div>
				<ul class="divide-y divide-[var(--ui-divider,#2a2e39)]">
					{#each constituents as item (item.instrument)}
						{@const itemMeta = STATUS_META[item.status]}
						<li
							data-testid="constituent-status-row"
							data-constituent={item.instrument}
							data-status={item.status}
							class="px-3 py-2"
						>
							<div class="flex items-center justify-between gap-2">
								<span class="truncate font-mono text-xs text-[var(--ui-text,#d1d4dc)]">
									{item.instrument}
								</span>
								<span
									class="inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] {itemMeta.badgeClass}"
								>
									<span class="h-1.5 w-1.5 rounded-full {itemMeta.dotClass}"></span>
									{itemMeta.label}
								</span>
							</div>
							{#if item.error}
								<p data-testid="constituent-status-error" class="mt-1 text-[11px] text-[#ef5350]">
									{item.error}
								</p>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
{:else}
	<span
		data-testid="connection-status"
		data-status={status}
		title={tooltip}
		class="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs transition-colors {meta.badgeClass}"
	>
		<span class="h-1.5 w-1.5 rounded-full {meta.dotClass}"></span>
		{meta.label}
	</span>
{/if}
