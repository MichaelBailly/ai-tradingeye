<script lang="ts">
	import { tick } from 'svelte';
	import { filterAndRankPairs } from '#lib/pairs/ranking.ts';
	import type { Pair } from '#lib/types/market.ts';
	import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';

	interface Props {
		activePair: string;
		pairs: Pair[];
		loading?: boolean;
		stale?: boolean;
		onSelect: (pair: Pair) => void;
		onOpen?: () => void;
	}

	const MAX_VISIBLE_RESULTS = 150;

	let { activePair, pairs, loading = false, stale = false, onSelect, onOpen }: Props = $props();

	let open = $state(false);
	let query = $state('');
	let highlightedIndex = $state(0);

	let rootEl: HTMLDivElement | undefined = $state();
	let inputEl: HTMLInputElement | undefined = $state();
	let listEl: HTMLUListElement | undefined = $state();

	const filteredPairs = $derived(filterAndRankPairs(pairs, query).slice(0, MAX_VISIBLE_RESULTS));

	$effect(() => {
		const maxIdx = Math.max(0, filteredPairs.length - 1);
		if (highlightedIndex > maxIdx) {
			highlightedIndex = maxIdx;
		}
	});

	async function openSwitcher(): Promise<void> {
		if (!open) {
			open = true;
			query = '';
			highlightedIndex = 0;
			onOpen?.();
		}
		await tick();
		inputEl?.focus();
	}

	function closeSwitcher(): void {
		open = false;
		query = '';
		highlightedIndex = 0;
	}

	function selectPair(pair: Pair): void {
		closeSwitcher();
		onSelect(pair);
	}

	function scrollHighlightedIntoView(index: number): void {
		if (!listEl) return;
		const item = listEl.children[index] as HTMLElement | undefined;
		item?.scrollIntoView({ block: 'nearest' });
	}

	function handleInputKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			closeSwitcher();
			return;
		}

		if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (filteredPairs.length === 0) return;
			highlightedIndex = (highlightedIndex + 1) % filteredPairs.length;
			scrollHighlightedIntoView(highlightedIndex);
			return;
		}

		if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (filteredPairs.length === 0) return;
			highlightedIndex = (highlightedIndex - 1 + filteredPairs.length) % filteredPairs.length;
			scrollHighlightedIntoView(highlightedIndex);
			return;
		}

		if (event.key === 'Enter') {
			event.preventDefault();
			const chosen = filteredPairs[highlightedIndex];
			if (chosen) {
				selectPair(chosen);
			}
		}
	}

	function handleGlobalKeydown(event: KeyboardEvent): void {
		const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
		if (isCmdK) {
			event.preventDefault();
			if (open) {
				closeSwitcher();
			} else {
				void openSwitcher();
			}
			return;
		}

		if (event.key === 'Escape' && open) {
			event.preventDefault();
			closeSwitcher();
			return;
		}

		if (
			event.key === '/' &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			!open &&
			!shouldSuppressChartShortcuts(event.target)
		) {
			event.preventDefault();
			void openSwitcher();
		}
	}

	function handleGlobalPointerDown(event: PointerEvent | MouseEvent): void {
		if (!open) return;
		const target = event.target;
		if (target instanceof Node && rootEl?.contains(target)) {
			return;
		}
		closeSwitcher();
	}
</script>

<svelte:window onkeydown={handleGlobalKeydown} onpointerdown={handleGlobalPointerDown} />

<div bind:this={rootEl} class="relative inline-flex items-center">
	<button
		type="button"
		data-testid="pair-switcher-trigger"
		aria-haspopup="listbox"
		aria-expanded={open}
		onclick={() => (open ? closeSwitcher() : void openSwitcher())}
		class="inline-flex items-center gap-2 rounded border border-transparent bg-[#1e222d] px-2.5 py-1 text-sm font-semibold tracking-tight text-white transition hover:border-[#363a45] hover:bg-[#2a2e39] focus:border-[#2962ff] focus:outline-none"
	>
		<span data-testid="active-pair">{activePair}</span>
		<kbd
			class="rounded border border-[#363a45] bg-[#131722] px-1 py-0.5 font-mono text-[10px] font-normal text-[#787b86]"
		>
			/
		</kbd>
	</button>

	{#if open}
		<div
			data-testid="pair-switcher-popover"
			class="absolute top-full left-0 z-50 mt-1.5 w-72 overflow-hidden rounded-md border border-[#2a2e39] bg-[#1e222d] shadow-2xl"
		>
			<div class="border-b border-[#2a2e39] p-2">
				<input
					bind:this={inputEl}
					bind:value={query}
					type="text"
					data-testid="pair-search-input"
					data-suppress-chart-shortcuts="true"
					placeholder="Search Kraken pairs (e.g. ETH/USD)..."
					aria-label="Search Kraken pairs"
					autocomplete="off"
					spellcheck="false"
					onkeydown={handleInputKeydown}
					oninput={() => {
						highlightedIndex = 0;
					}}
					class="w-full rounded border border-[#363a45] bg-[#131722] px-2.5 py-1.5 text-xs text-white placeholder-[#787b86] focus:border-[#2962ff] focus:ring-0 focus:outline-none"
				/>
			</div>

			{#if stale}
				<div
					class="border-b border-[#2a2e39] bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300"
				>
					Showing cached pair list (Kraken unreachable)
				</div>
			{/if}

			{#if loading && pairs.length === 0}
				<div class="px-3 py-6 text-center text-xs text-[#787b86]">Loading Kraken pairs...</div>
			{:else if filteredPairs.length === 0}
				<div class="px-3 py-6 text-center text-xs text-[#787b86]">No matching pairs</div>
			{:else}
				<ul
					bind:this={listEl}
					role="listbox"
					aria-label="Kraken spot pairs"
					class="max-h-72 overflow-y-auto py-1"
				>
					{#each filteredPairs as pair, index (pair.id)}
						{@const isSelected = pair.displayName === activePair}
						{@const isHighlighted = index === highlightedIndex}
						<li role="option" aria-selected={isSelected}>
							<button
								type="button"
								data-testid="pair-option"
								data-pair={pair.displayName}
								data-highlighted={isHighlighted ? 'true' : 'false'}
								onclick={() => selectPair(pair)}
								onmouseenter={() => {
									highlightedIndex = index;
								}}
								class="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs transition {isHighlighted
									? 'bg-[#2962ff]/25 text-white'
									: 'text-[#d1d4dc] hover:bg-[#2a2e39]'}"
							>
								<span class="flex items-center gap-1.5 font-medium">
									<span>{pair.displayName}</span>
									{#if isSelected}
										<span class="h-1.5 w-1.5 rounded-full bg-[#2962ff]"></span>
									{/if}
								</span>
								<span class="font-mono text-[10px] text-[#787b86]">
									{pair.base} / {pair.quote}
								</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}
</div>
