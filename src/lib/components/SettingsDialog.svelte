<script lang="ts">
	import type { Snippet } from 'svelte';
	import CloseIcon from './CloseIcon.svelte';
	import { trapDialogFocus } from './dialogFocus';

	export interface SettingsTab {
		readonly id: string;
		readonly label: string;
	}

	interface Props {
		title: string;
		titleId: string;
		closeLabel?: string;
		closeTestId?: string;
		backdropTestId: string;
		modalTestId: string;
		drawingId?: string;
		size?: 'sm' | 'md';
		tabs?: readonly SettingsTab[];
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
		activeTab = undefined,
		onTabChange = undefined,
		onReset = undefined,
		resetDisabled = false,
		onClose,
		children
	}: Props = $props();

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

	function handleTabKeydown(event: KeyboardEvent, index: number): void {
		if (!tabs || tabs.length === 0) return;
		let nextIndex: number;
		switch (event.key) {
			case 'ArrowRight':
				nextIndex = (index + 1) % tabs.length;
				break;
			case 'ArrowLeft':
				nextIndex = (index - 1 + tabs.length) % tabs.length;
				break;
			case 'Home':
				nextIndex = 0;
				break;
			case 'End':
				nextIndex = tabs.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		const nextTab = tabs[nextIndex];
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
		class="flex max-h-full w-full flex-col overflow-hidden rounded-lg border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] text-xs text-[var(--ui-text,#d1d4dc)] shadow-2xl {size ===
		'md'
			? 'max-w-[440px]'
			: 'max-w-[380px]'}"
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
						onkeydown={(event) => handleTabKeydown(event, index)}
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
