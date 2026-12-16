<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { getStartupState, normalizeIpcError, retryStartup } from '#lib/ipc/startup.ts';
	import type { IpcError, StartupState } from '#lib/ipc/types.ts';

	interface Props {
		loadStartupState?: () => Promise<StartupState>;
		retryStartupState?: () => Promise<StartupState>;
		pollIntervalMs?: number;
		children?: Snippet;
	}

	let {
		loadStartupState = () => getStartupState(),
		retryStartupState = () => retryStartup(),
		pollIntervalMs = 50,
		children
	}: Props = $props();

	let phase = $state<'initializing' | 'ready' | 'error'>('initializing');
	let error = $state<IpcError | null>(null);
	let requestId = 0;
	let pollTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;

	function clearPollTimer(): void {
		if (pollTimer !== null) {
			clearTimeout(pollTimer);
			pollTimer = null;
		}
	}

	async function runStartupRequest(loader: () => Promise<StartupState>): Promise<void> {
		clearPollTimer();
		const currentRequest = ++requestId;
		phase = 'initializing';
		error = null;
		try {
			const result = await loader();
			if (disposed || currentRequest !== requestId) return;
			phase = result.state;
			if (result.state === 'initializing') {
				pollTimer = setTimeout(() => {
					if (!disposed && currentRequest === requestId) {
						void runStartupRequest(loadStartupState);
					}
				}, pollIntervalMs);
			}
		} catch (caught) {
			if (disposed || currentRequest !== requestId) return;
			error = normalizeIpcError(caught);
			phase = 'error';
		}
	}

	onMount(() => {
		void runStartupRequest(loadStartupState);
		return () => {
			disposed = true;
			clearPollTimer();
		};
	});
</script>

{#if phase === 'ready' && children}
	{@render children()}
{:else}
	<main
		class="flex h-screen w-screen items-center justify-center bg-[#131722] p-6 text-[#d1d4dc]"
		data-testid="desktop-startup-shell"
		data-startup-state={phase}
	>
		<section
			class="w-full max-w-md rounded-lg border border-[#363a45] bg-[#1e222d] p-6 shadow-lg"
			aria-live="polite"
		>
			<h1 class="text-base font-semibold tracking-tight text-[#d1d4dc]">ai-tradingeye</h1>
			{#if phase === 'initializing'}
				<p class="mt-3 text-sm text-[#787b86]" data-testid="desktop-startup-status">
					Initializing desktop runtime…
				</p>
			{:else if phase === 'ready'}
				<p class="mt-3 text-sm text-[#26a69a]" data-testid="desktop-startup-status">
					Desktop runtime ready
				</p>
			{:else if error}
				<p class="mt-3 text-sm text-[#ef5350]" data-testid="desktop-startup-error">
					{error.message}
				</p>
				<p class="mt-1 font-mono text-xs text-[#787b86]" data-testid="desktop-startup-error-code">
					{error.code}
				</p>
				<button
					type="button"
					class="mt-4 rounded bg-[#2962ff] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#1e53e5]"
					onclick={() => void runStartupRequest(retryStartupState)}
				>
					Retry
				</button>
			{/if}
		</section>
	</main>
{/if}
