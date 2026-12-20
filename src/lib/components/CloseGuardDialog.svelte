<script lang="ts">
	import type { ShutdownBlockReason } from '#lib/ipc/types.ts';
	import { trapDialogFocus } from './dialogFocus.ts';

	interface Props {
		phase: 'idle' | 'draining' | 'blocked' | 'closing';
		reason: ShutdownBlockReason | null;
		message: string | null;
		onRetry: () => void;
		onCancelClose: () => void;
		onQuitAnyway: () => void;
	}

	let { phase, reason, message, onRetry, onCancelClose, onQuitAnyway }: Props = $props();

	const visible = $derived(phase === 'draining' || phase === 'blocked');
	const title = $derived(
		phase === 'draining'
			? 'Saving changes…'
			: reason === 'timeout'
				? 'Saving is taking longer than expected'
				: 'Unable to finish saving'
	);

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function focusDialog(element: HTMLDivElement) {
		return trapDialogFocus(element, () => {
			if (phase === 'blocked') {
				onCancelClose();
			}
		});
	}
</script>

{#if visible}
	<div
		role="presentation"
		data-testid="close-guard-backdrop"
		data-suppress-chart-shortcuts="true"
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
		onpointerdown={stopPropagation}
		onpointerup={stopPropagation}
		onmousedown={stopPropagation}
		ondblclick={stopPropagation}
		onwheel={stopPropagation}
	>
		<div
			{@attach focusDialog}
			role="dialog"
			aria-modal="true"
			aria-labelledby="close-guard-title"
			tabindex="-1"
			data-testid="close-guard-dialog"
			data-shutdown-phase={phase}
			data-shutdown-reason={reason ?? ''}
			data-suppress-chart-shortcuts="true"
			class="flex w-full max-w-[420px] flex-col overflow-hidden rounded-lg border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] text-xs text-[var(--ui-text,#d1d4dc)] shadow-2xl"
			onpointerdown={stopPropagation}
			onpointerup={stopPropagation}
			onmousedown={stopPropagation}
			ondblclick={stopPropagation}
			onwheel={stopPropagation}
		>
			<header class="border-b border-[var(--ui-divider,#2a2e39)] px-4 py-3">
				<h2 id="close-guard-title" class="text-sm font-semibold text-white">
					{title}
				</h2>
			</header>

			<div class="space-y-2.5 p-4">
				{#if phase === 'draining'}
					<p class="text-[var(--ui-text,#d1d4dc)]" data-testid="close-guard-status">
						Waiting for pending Drawing, Template, and configuration writes to finish before
						closing…
					</p>
				{:else}
					<p class="text-[var(--ui-text,#d1d4dc)]" data-testid="close-guard-message">
						{message ?? 'Pending changes could not be confirmed before closing.'}
					</p>
					<p class="text-[var(--ui-muted,#787b86)]">
						Retry observes pending writes without replaying uncertain changes. Choosing Quit Anyway
						closes immediately and may lose unsaved changes.
					</p>
				{/if}
			</div>

			{#if phase === 'blocked'}
				<footer
					class="flex items-center justify-end gap-2 border-t border-[var(--ui-divider,#2a2e39)] px-4 py-3"
				>
					<button
						type="button"
						data-testid="close-guard-cancel"
						onclick={onCancelClose}
						class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-3 py-1.5 text-xs font-medium text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
					>
						Cancel Close
					</button>
					<button
						type="button"
						data-testid="close-guard-retry"
						onclick={onRetry}
						class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
					>
						Retry
					</button>
					<button
						type="button"
						data-testid="close-guard-quit-anyway"
						onclick={onQuitAnyway}
						class="rounded border border-[#ef5350]/60 bg-[#ef5350]/15 px-3 py-1.5 text-xs font-medium text-[#ef5350] transition-colors hover:bg-[#ef5350]/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ef5350]"
					>
						Quit Anyway
					</button>
				</footer>
			{/if}
		</div>
	</div>
{/if}
