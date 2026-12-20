<script lang="ts">
	import type { Snippet } from 'svelte';
	import CloseIcon from './CloseIcon.svelte';
	import { trapDialogFocus } from './dialogFocus';

	export interface SettingsTab {
		readonly id: string;
		readonly label: string;
	}

	export interface SettingsNavGroup {
		readonly id: string;
		readonly label: string;
		readonly items: readonly SettingsTab[];
	}

	interface Props {
		title: string;
		titleId: string;
		closeLabel?: string;
		closeTestId?: string;
		backdropTestId: string;
		modalTestId: string;
		drawingId?: string;
		size?: 'sm' | 'md' | 'lg';
		tabs?: readonly SettingsTab[];
		navGroups?: readonly SettingsNavGroup[];
		activeTab?: string;
		onTabChange?: (tabId: string) => void;
		onReset?: () => void;
		resetDisabled?: boolean;
		onClose: () => void;
		children: Snippet;
	}

	let {
		title,
		titleId,
		closeLabel = 'Close settings',
		closeTestId = 'settings-close-btn',
		backdropTestId,
		modalTestId,
		drawingId = undefined,
		size = 'sm',
		tabs = undefined,
		navGroups = undefined,
		activeTab = undefined,
		onTabChange = undefined,
		onReset = undefined,
		resetDisabled = false,
		onClose,
		children
	}: Props = $props();

	const hasSidebar = $derived(Boolean(navGroups && navGroups.length > 0));
	const sidebarItems = $derived(navGroups ? navGroups.flatMap((group) => group.items) : []);

	const dialogSizeClass = $derived(
		size === 'lg' ? 'max-w-[640px]' : size === 'md' ? 'max-w-[440px]' : 'max-w-[380px]'
	);

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function handleBackdropPointerDown(event: PointerEvent): void {
		event.stopPropagation();
		if (event.target === event.currentTarget) {
			onClose();
		}
	}

	function focusDialog(element: HTMLDivElement) {
		return trapDialogFocus(element, () => onClose());
	}

	function handleTabKeydown(
		event: KeyboardEvent,
		items: readonly SettingsTab[],
		index: number,
		orientation: 'horizontal' | 'vertical'
	): void {
		if (items.length === 0) return;
		const nextKeys = orientation === 'vertical' ? ['ArrowDown', 'ArrowRight'] : ['ArrowRight'];
		const prevKeys = orientation === 'vertical' ? ['ArrowUp', 'ArrowLeft'] : ['ArrowLeft'];
		let nextIndex: number;
		if (nextKeys.includes(event.key)) {
			nextIndex = (index + 1) % items.length;
		} else if (prevKeys.includes(event.key)) {
			nextIndex = (index - 1 + items.length) % items.length;
		} else if (event.key === 'Home') {
			nextIndex = 0;
		} else if (event.key === 'End') {
			nextIndex = items.length - 1;
		} else {
			return;
		}
		event.preventDefault();
		const nextTab = items[nextIndex];
		if (!nextTab) return;
		onTabChange?.(nextTab.id);
		const tabEl = document.getElementById(`${titleId}-tab-${nextTab.id}`);
		tabEl?.focus();
	}
</script>

<div
	role="presentation"
	data-testid={backdropTestId}
	data-suppress-chart-shortcuts="true"
	class="absolute inset-0 z-30 flex items-center justify-center p-4"
	onpointerdown={handleBackdropPointerDown}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<div
		{@attach focusDialog}
		role="dialog"
		aria-modal="true"
		aria-labelledby={titleId}
		tabindex="-1"
		data-testid={modalTestId}
		data-drawing-id={drawingId}
		data-suppress-chart-shortcuts="true"
		class="flex max-h-full w-full flex-col overflow-hidden rounded-lg border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] text-xs text-[var(--ui-text,#d1d4dc)] shadow-2xl {dialogSizeClass} {hasSidebar
			? 'h-[520px]'
			: ''}"
		onpointerdown={stopPropagation}
		onpointerup={stopPropagation}
		onmousedown={stopPropagation}
		ondblclick={stopPropagation}
		onwheel={stopPropagation}
	>
		<header
			class="flex shrink-0 items-center justify-between border-b border-[var(--ui-divider,#2a2e39)] px-4 py-2.5"
		>
			<h2 id={titleId} class="text-sm font-semibold text-white">
				{title}
			</h2>
			<button
				type="button"
				data-testid={closeTestId}
				aria-label={closeLabel}
				title="Close"
				onclick={onClose}
				class="flex h-6 w-6 items-center justify-center rounded text-[var(--ui-muted,#787b86)] transition-colors hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
			>
				<CloseIcon />
			</button>
		</header>

		{#if hasSidebar && navGroups}
			<div class="flex min-h-0 flex-1">
				<div
					role="tablist"
					aria-orientation="vertical"
					aria-label="{title} sections"
					class="w-44 shrink-0 overflow-y-auto border-r border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-canvas,#131722)]/40 p-2"
				>
					{#each navGroups as group, groupIndex (group.id)}
						<div class={groupIndex > 0 ? 'mt-3' : ''}>
							<div
								aria-hidden="true"
								class="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
							>
								{group.label}
							</div>
							<div class="space-y-0.5">
								{#each group.items as item (item.id)}
									{@const isSelected = activeTab === item.id}
									{@const flatIndex = sidebarItems.findIndex((entry) => entry.id === item.id)}
									<button
										type="button"
										role="tab"
										id="{titleId}-tab-{item.id}"
										aria-selected={isSelected}
										aria-controls="{titleId}-panel-{item.id}"
										tabindex={isSelected ? 0 : -1}
										onclick={() => onTabChange?.(item.id)}
										onkeydown={(event) =>
											handleTabKeydown(event, sidebarItems, flatIndex, 'vertical')}
										class="flex w-full items-center rounded px-2.5 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ui-focus,#5b9cf6)] {isSelected
											? 'bg-[var(--ui-divider,#2a2e39)] text-white'
											: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-divider,#2a2e39)]/50 hover:text-[var(--ui-text,#d1d4dc)]'}"
									>
										{item.label}
									</button>
								{/each}
							</div>
						</div>
					{/each}
				</div>
				<div class="min-h-0 flex-1 overflow-y-auto p-4">
					{@render children()}
				</div>
			</div>
		{:else}
			{#if tabs && tabs.length > 0}
				<div
					role="tablist"
					aria-label="{title} sections"
					class="flex shrink-0 gap-1 border-b border-[var(--ui-divider,#2a2e39)] px-4"
				>
					{#each tabs as tab, index (tab.id)}
						{@const isSelected = activeTab === tab.id}
						<button
							type="button"
							role="tab"
							id="{titleId}-tab-{tab.id}"
							aria-selected={isSelected}
							aria-controls="{titleId}-panel-{tab.id}"
							tabindex={isSelected ? 0 : -1}
							onclick={() => onTabChange?.(tab.id)}
							onkeydown={(event) => handleTabKeydown(event, tabs, index, 'horizontal')}
							class="-mb-px border-b-2 px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ui-focus,#5b9cf6)] {isSelected
								? 'border-[var(--ui-accent,#2962ff)] text-white'
								: 'border-transparent text-[var(--ui-muted,#787b86)] hover:text-[var(--ui-text,#d1d4dc)]'}"
						>
							{tab.label}
						</button>
					{/each}
				</div>
			{/if}

			<div class="min-h-0 flex-1 overflow-y-auto p-4">
				{@render children()}
			</div>
		{/if}

		<footer
			class="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--ui-divider,#2a2e39)] px-4 py-2.5"
		>
			<div>
				{#if onReset}
					<button
						type="button"
						onclick={onReset}
						disabled={resetDisabled}
						class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs font-medium text-[var(--ui-secondary,#b2b5be)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
					>
						Reset defaults
					</button>
				{/if}
			</div>
			<button
				type="button"
				onclick={onClose}
				class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
			>
				Done
			</button>
		</footer>
	</div>
</div>
