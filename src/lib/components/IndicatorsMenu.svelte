<script lang="ts">
	interface Props {
		rsiEnabled: boolean;
		rsiLength: number;
		bollingerEnabled: boolean;
		bollingerLength: number;
		bollingerMultiplier: number;
		volumeUnavailable?: boolean;
		onToggleRsi: () => void;
		onToggleBollinger: () => void;
	}

	let {
		rsiEnabled,
		rsiLength,
		bollingerEnabled,
		bollingerLength,
		bollingerMultiplier,
		volumeUnavailable = false,
		onToggleRsi,
		onToggleBollinger
	}: Props = $props();

	let open = $state(false);
	let rootEl: HTMLDivElement | undefined = $state();

	const indicators = $derived([
		{
			id: 'bollinger',
			name: 'Bollinger Bands',
			hint: 'Overlay',
			params: `${bollingerLength}, ${bollingerMultiplier}`,
			enabled: bollingerEnabled,
			requiresVolume: false,
			onToggle: onToggleBollinger
		},
		{
			id: 'rsi',
			name: 'RSI',
			hint: 'Relative Strength Index',
			params: `${rsiLength}`,
			enabled: rsiEnabled,
			requiresVolume: false,
			onToggle: onToggleRsi
		}
	]);

	const activeCount = $derived(indicators.filter((indicator) => indicator.enabled).length);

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

<div bind:this={rootEl} class="relative inline-flex items-center">
	<button
		type="button"
		aria-expanded={open}
		aria-controls="indicators-menu"
		aria-haspopup="true"
		onclick={() => (open = !open)}
		class="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:border-[var(--ui-accent,#2962ff)] focus-visible:outline-none {open
			? 'border-[var(--ui-accent,#2962ff)] bg-[var(--ui-divider,#2a2e39)] text-white'
			: 'border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border,#363a45)] hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white'}"
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class="h-3.5 w-3.5"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M1.5 12 5.5 7l3 3 6-7" />
		</svg>
		Indicators
		{#if activeCount > 0}
			<span
				aria-hidden="true"
				class="rounded-sm bg-[var(--ui-accent,#2962ff)] px-1 font-mono text-[10px] leading-4 text-white"
			>
				{activeCount}
			</span>
		{/if}
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class="h-3 w-3 text-[var(--ui-muted,#787b86)] transition-transform {open ? 'rotate-180' : ''}"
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
		<div
			id="indicators-menu"
			data-testid="indicators-menu"
			class="absolute top-full left-0 z-50 mt-1.5 w-72 overflow-hidden rounded-md border border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] shadow-2xl"
		>
			<div
				class="border-b border-[var(--ui-divider,#2a2e39)] px-3 py-2 text-[10px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
			>
				Indicators
			</div>
			<ul class="py-1">
				{#each indicators as indicator (indicator.id)}
					{@const disabled = indicator.requiresVolume && volumeUnavailable}
					<li>
						<label
							title={disabled ? 'Unavailable for Chart Expressions' : undefined}
							class="flex items-center gap-3 px-3 py-2 transition-colors {disabled
								? 'cursor-not-allowed opacity-50'
								: 'cursor-pointer hover:bg-[var(--ui-divider,#2a2e39)]'}"
						>
							<input
								type="checkbox"
								aria-label={indicator.name}
								checked={indicator.enabled && !disabled}
								{disabled}
								onchange={indicator.onToggle}
								class="h-3.5 w-3.5 rounded-sm border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] text-[var(--ui-accent,#2962ff)] focus:ring-[var(--ui-accent,#2962ff)] focus:ring-offset-[var(--ui-surface,#1e222d)] {disabled
									? 'cursor-not-allowed'
									: 'cursor-pointer'}"
							/>
							<span class="flex min-w-0 flex-1 flex-col">
								<span class="text-xs font-medium text-[var(--ui-text,#d1d4dc)]"
									>{indicator.name}</span
								>
								<span class="truncate text-[10px] text-[var(--ui-muted,#787b86)]"
									>{disabled ? 'Unavailable for Chart Expressions' : indicator.hint}</span
								>
							</span>
							<span
								data-testid="indicator-params-{indicator.id}"
								class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ui-muted,#787b86)]"
							>
								{indicator.params}
							</span>
						</label>
					</li>
				{/each}
			</ul>
			{#if volumeUnavailable}
				<div
					data-testid="indicators-volume-unavailable-note"
					class="border-t border-[var(--ui-divider,#2a2e39)] px-3 py-1.5 text-[10px] text-[var(--ui-muted,#787b86)]"
				>
					Volume-dependent Indicators are unavailable for Chart Expressions.
				</div>
			{/if}
		</div>
	{/if}
</div>
