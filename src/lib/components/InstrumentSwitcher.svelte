<script lang="ts">
	import { tick } from 'svelte';
	import {
		extractOperandAtCursor,
		formatCompactExpression,
		formatInsertedOperand,
		isChartExpression,
		isExpressionDraft,
		replaceOperandAtCursor,
		resolveChartExpression,
		type ExpressionError
	} from '#lib/expressions/index.ts';
	import {
		filterAndRankInstruments,
		type MarketFilter,
		type CryptoExchangeFilter
	} from '#lib/instruments/ranking.ts';
	import { ALPACA_UNCONFIGURED_HINT, type Instrument } from '#lib/types/market.ts';
	import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';

	import SegmentedControl from './SegmentedControl.svelte';

	interface Props {
		activeInstrument: string;
		instruments: Instrument[];
		loading?: boolean;
		stale?: boolean;
		catalogError?: string | null;
		usStocksAvailable?: boolean;
		usStocksUnavailableReason?: string;
		onSelect: (instrument: Instrument) => void;
		onSelectExpression?: (expression: string) => void;
		onOpen?: () => void;
		onConfigureAlpaca?: () => void;
	}

	const MAX_VISIBLE_RESULTS = 150;

	const EXCHANGES = [
		{ value: 'all', label: 'All Exchanges' },
		{ value: 'KRAKEN', label: 'Kraken' },
		{ value: 'OKX', label: 'OKX' }
	] as const;

	const MARKET_TABS: ReadonlyArray<{ id: MarketFilter; label: string }> = [
		{ id: 'all', label: 'All' },
		{ id: 'crypto', label: 'Crypto' },
		{ id: 'us_equity', label: 'US Stocks' }
	];

	let {
		activeInstrument,
		instruments,
		loading = false,
		stale = false,
		catalogError,
		usStocksAvailable = true,
		usStocksUnavailableReason = ALPACA_UNCONFIGURED_HINT,
		onSelect,
		onSelectExpression = undefined,
		onOpen,
		onConfigureAlpaca = undefined
	}: Props = $props();

	let open = $state(false);
	let query = $state('');
	let cursorPos = $state(0);
	let expressionError = $state<ExpressionError | null>(null);
	let activeMarket = $state<MarketFilter>('all');
	let activeExchange = $state<CryptoExchangeFilter>('all');
	let highlightedIndex = $state(0);

	let rootEl: HTMLDivElement | undefined = $state();
	let inputEl: HTMLInputElement | undefined = $state();
	let listEl: HTMLUListElement | undefined = $state();

	const isActiveExpression = $derived(isChartExpression(activeInstrument));
	const headerLabel = $derived(formatCompactExpression(activeInstrument, instruments));
	const isExprMode = $derived(isExpressionDraft(query, instruments));
	const activeOperand = $derived(isExprMode ? extractOperandAtCursor(query, cursorPos) : null);

	const filteredInstruments = $derived.by(() => {
		if (
			expressionError?.code === 'ambiguous_instrument' &&
			expressionError.candidates &&
			expressionError.candidates.length > 0
		) {
			return expressionError.candidates;
		}
		const searchQuery =
			isExprMode && activeOperand ? (activeOperand.isNumber ? '' : activeOperand.query) : query;
		return filterAndRankInstruments(instruments, searchQuery, activeMarket, activeExchange).slice(
			0,
			MAX_VISIBLE_RESULTS
		);
	});

	$effect(() => {
		if (!usStocksAvailable && activeMarket === 'us_equity') {
			activeMarket = 'all';
		}
	});

	$effect(() => {
		if (filteredInstruments.length === 0) {
			highlightedIndex = isExprMode ? -1 : 0;
			return;
		}
		if (highlightedIndex >= filteredInstruments.length) {
			highlightedIndex = isExprMode ? -1 : filteredInstruments.length - 1;
		}
	});

	function syncCursor(): void {
		if (inputEl && inputEl.selectionStart !== null) {
			cursorPos = inputEl.selectionStart;
		} else {
			cursorPos = query.length;
		}
	}

	async function openSwitcher(): Promise<void> {
		if (!open) {
			open = true;
			const isExpr = isChartExpression(activeInstrument);
			query = isExpr ? activeInstrument : '';
			cursorPos = query.length;
			expressionError = null;
			highlightedIndex = isExpr ? -1 : 0;
			onOpen?.();
		}
		await tick();
		inputEl?.focus();
		if (query) {
			inputEl?.select();
		}
	}

	export function openMenu(): Promise<void> {
		return openSwitcher();
	}

	function closeSwitcher(): void {
		open = false;
		query = '';
		cursorPos = 0;
		expressionError = null;
		highlightedIndex = 0;
	}

	function selectInstrument(instrument: Instrument): void {
		closeSwitcher();
		onSelect(instrument);
	}

	function selectExpression(expression: string): void {
		closeSwitcher();
		onSelectExpression?.(expression);
	}

	async function applyOperandSuggestion(instrument: Instrument): Promise<void> {
		const isDisambiguating =
			expressionError?.code === 'ambiguous_instrument' &&
			expressionError.start !== undefined &&
			expressionError.end !== undefined;
		const span = isDisambiguating
			? {
					start: expressionError!.start!,
					end: expressionError!.end!,
					query: expressionError!.token ?? ''
				}
			: extractOperandAtCursor(query, inputEl?.selectionStart ?? cursorPos);
		const replacement = isDisambiguating
			? instrument.id
			: formatInsertedOperand(instrument, instruments, span.query);
		const next = replaceOperandAtCursor(query, span, replacement);
		query = next.text;
		cursorPos = next.cursor;
		expressionError = null;
		highlightedIndex = -1;
		await tick();
		inputEl?.focus();
		inputEl?.setSelectionRange(next.cursor, next.cursor);
	}

	function handleOptionClick(instrument: Instrument): void {
		if (isExprMode) {
			void applyOperandSuggestion(instrument);
			return;
		}
		selectInstrument(instrument);
	}

	function scrollHighlightedIntoView(index: number): void {
		if (!listEl || index < 0) return;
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
			if (filteredInstruments.length === 0) return;
			highlightedIndex =
				highlightedIndex < 0 ? 0 : (highlightedIndex + 1) % filteredInstruments.length;
			scrollHighlightedIntoView(highlightedIndex);
			return;
		}

		if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (filteredInstruments.length === 0) return;
			highlightedIndex =
				highlightedIndex < 0
					? filteredInstruments.length - 1
					: (highlightedIndex - 1 + filteredInstruments.length) % filteredInstruments.length;
			scrollHighlightedIntoView(highlightedIndex);
			return;
		}

		if (
			event.key === 'Tab' &&
			isExprMode &&
			filteredInstruments.length > 0 &&
			(expressionError?.code === 'ambiguous_instrument' || !activeOperand?.isNumber)
		) {
			event.preventDefault();
			const chosen = filteredInstruments[highlightedIndex >= 0 ? highlightedIndex : 0];
			if (chosen) {
				void applyOperandSuggestion(chosen);
			}
			return;
		}

		if (event.key === 'Enter') {
			event.preventDefault();
			if (isExprMode) {
				if (highlightedIndex >= 0 && filteredInstruments[highlightedIndex]) {
					void applyOperandSuggestion(filteredInstruments[highlightedIndex]);
					return;
				}
				if (isActiveExpression && query === activeInstrument) {
					closeSwitcher();
					return;
				}
				const resolved = resolveChartExpression(query, instruments);
				if (!resolved.ok) {
					expressionError = resolved.error;
					highlightedIndex = -1;
					if (resolved.error.start !== undefined && resolved.error.end !== undefined) {
						cursorPos = resolved.error.start;
						inputEl?.setSelectionRange(resolved.error.start, resolved.error.end);
					}
					return;
				}
				selectExpression(resolved.value.canonical);
				return;
			}
			const chosen = filteredInstruments[highlightedIndex >= 0 ? highlightedIndex : 0];
			if (chosen) {
				selectInstrument(chosen);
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
		data-testid="instrument-switcher-trigger"
		aria-haspopup="listbox"
		aria-expanded={open}
		onclick={() => (open ? closeSwitcher() : void openSwitcher())}
		class="inline-flex items-center gap-2 rounded border border-transparent bg-[var(--ui-surface,#1e222d)] px-2.5 py-1 text-sm font-semibold tracking-tight text-white transition hover:border-[var(--ui-border,#363a45)] hover:bg-[var(--ui-divider,#2a2e39)] focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
	>
		<span data-testid="active-instrument" title={isActiveExpression ? activeInstrument : undefined}
			>{headerLabel}</span
		>
		<kbd
			class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-1 py-0.5 font-mono text-[10px] font-normal text-[var(--ui-muted,#787b86)]"
		>
			/
		</kbd>
	</button>

	{#if open}
		<div
			role="dialog"
			aria-label="Instrument switcher"
			tabindex="-1"
			data-testid="instrument-switcher-popover"
			data-suppress-chart-shortcuts="true"
			onpointerdown={(event) => event.stopPropagation()}
			onmousedown={(event) => event.stopPropagation()}
			onwheel={(event) => event.stopPropagation()}
			class="absolute top-full left-0 z-50 mt-1.5 w-80 overflow-hidden rounded-md border border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] shadow-2xl"
		>
			<div class="border-b border-[var(--ui-divider,#2a2e39)] p-2">
				<input
					bind:this={inputEl}
					bind:value={query}
					type="text"
					data-testid="instrument-search-input"
					data-suppress-chart-shortcuts="true"
					placeholder="Search instruments or expression (e.g. BTCUSD * 3 / 2)..."
					aria-label="Search instruments"
					aria-invalid={expressionError ? 'true' : undefined}
					aria-describedby={expressionError ? 'expression-error-msg' : undefined}
					autocomplete="off"
					spellcheck="false"
					onkeydown={handleInputKeydown}
					oninput={() => {
						expressionError = null;
						syncCursor();
						highlightedIndex = isExpressionDraft(query, instruments) ? -1 : 0;
					}}
					onclick={syncCursor}
					onkeyup={syncCursor}
					onselect={syncCursor}
					onfocus={syncCursor}
					class="w-full rounded border bg-[var(--ui-canvas,#131722)] px-2.5 py-1.5 text-xs text-white placeholder-[var(--ui-muted,#787b86)] focus:ring-0 focus:outline-none {expressionError
						? 'border-[#ef5350] focus:border-[#ef5350]'
						: 'border-[var(--ui-border,#363a45)] focus:border-[var(--ui-accent,#2962ff)]'}"
				/>
				{#if expressionError}
					<div
						id="expression-error-msg"
						role="alert"
						data-testid="expression-error"
						class="mt-1.5 rounded border border-[#ef5350]/50 bg-[#ef5350]/10 px-2 py-1 text-[11px] text-[#ef5350]"
					>
						{expressionError.message}
					</div>
				{/if}
			</div>

			<div
				role="tablist"
				aria-label="Market filter"
				class="flex items-center gap-1 border-b border-[var(--ui-divider,#2a2e39)] px-2 py-1.5"
			>
				{#each MARKET_TABS as tab (tab.id)}
					{@const isActive = activeMarket === tab.id}
					{@const isDisabled = tab.id === 'us_equity' && !usStocksAvailable}
					<button
						type="button"
						role="tab"
						aria-selected={isActive}
						disabled={isDisabled}
						data-testid={`market-tab-${tab.id}`}
						title={isDisabled ? usStocksUnavailableReason : undefined}
						onclick={() => {
							if (isDisabled) return;
							activeMarket = tab.id;
							highlightedIndex = 0;
						}}
						class="rounded px-2 py-1 text-[11px] font-medium transition {isDisabled
							? 'cursor-not-allowed text-[var(--ui-muted,#787b86)]/50'
							: isActive
								? 'bg-[var(--ui-accent,#2962ff)] text-white'
								: 'text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white'}"
					>
						{tab.label}
					</button>
				{/each}
			</div>

			{#if activeMarket === 'crypto'}
				<div class="border-b border-[var(--ui-divider,#2a2e39)] px-2 py-1.5">
					<SegmentedControl
						label="Exchange"
						options={EXCHANGES}
						value={activeExchange}
						onChange={(exchange: CryptoExchangeFilter) => {
							activeExchange = exchange;
							highlightedIndex = 0;
							inputEl?.focus();
						}}
					/>
				</div>
			{/if}

			{#if !usStocksAvailable}
				<div
					data-testid="us-stocks-config-hint"
					class="flex items-center justify-between gap-2 border-b border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-canvas,#131722)]/70 px-2.5 py-1.5 text-[11px] text-[var(--ui-muted,#787b86)]"
				>
					<span>{usStocksUnavailableReason}</span>
					{#if onConfigureAlpaca}
						<button
							type="button"
							data-testid="switcher-configure-alpaca-btn"
							onclick={() => {
								closeSwitcher();
								onConfigureAlpaca();
							}}
							class="shrink-0 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-2 py-0.5 text-[11px] font-medium text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-accent,#2962ff)] hover:text-white"
						>
							Configure
						</button>
					{/if}
				</div>
			{/if}

			{#if stale}
				<div
					role="status"
					data-testid="catalog-error"
					class="border-b border-[var(--ui-divider,#2a2e39)] bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300"
				>
					{catalogError ?? 'Showing cached instrument list (upstream unreachable)'}
				</div>
			{/if}

			{#if loading && instruments.length === 0}
				<div class="px-3 py-6 text-center text-xs text-[var(--ui-muted,#787b86)]">
					Loading instruments...
				</div>
			{:else if filteredInstruments.length === 0}
				<div class="px-3 py-6 text-center text-xs text-[var(--ui-muted,#787b86)]">
					No matching instruments
				</div>
			{:else}
				<ul
					bind:this={listEl}
					role="listbox"
					aria-label="Instruments"
					class="max-h-72 overflow-y-auto py-1"
				>
					{#each filteredInstruments as instrument, index (instrument.id)}
						{@const isSelected = instrument.id === activeInstrument}
						{@const isHighlighted = index === highlightedIndex}
						{@const showCompanyName =
							instrument.displayName && instrument.displayName !== instrument.symbol}
						<li role="option" aria-selected={isSelected}>
							<button
								type="button"
								data-testid="instrument-option"
								data-instrument={instrument.id}
								data-highlighted={isHighlighted ? 'true' : 'false'}
								onmousedown={(event) => event.preventDefault()}
								onclick={() => handleOptionClick(instrument)}
								onmouseenter={() => {
									if (!isExprMode) {
										highlightedIndex = index;
									}
								}}
								class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition {isHighlighted
									? 'bg-[var(--ui-accent,#2962ff)]/25 text-white'
									: 'text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)]'}"
							>
								<span class="min-w-0 flex-1">
									<span class="flex items-center gap-1.5 font-medium">
										<span class="truncate">{instrument.symbol}</span>
										{#if isSelected}
											<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ui-accent,#2962ff)]"
											></span>
										{/if}
									</span>
									{#if showCompanyName}
										<span class="block truncate text-[11px] text-[var(--ui-muted,#787b86)]">
											{instrument.displayName}
										</span>
									{/if}
								</span>
								<span class="shrink-0 font-mono text-[10px] text-[var(--ui-muted,#787b86)]">
									{instrument.exchange}
								</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}
</div>
