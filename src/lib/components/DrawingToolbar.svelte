<script lang="ts">
	import LockIcon from './LockIcon.svelte';
	import { DEFAULT_MAGNET_MODE, type MagnetMode } from '#lib/chart/magnet.ts';
	import type { DrawingTool } from '#lib/types/drawings.ts';
	import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';

	interface Props {
		lockAllDrawings?: boolean;
		onLockAllDrawingsChange?: (locked: boolean) => void;
		magnetMode?: MagnetMode;
		onMagnetModeChange?: (mode: MagnetMode) => void;
		activeTool: DrawingTool;
		onSelect: (tool: DrawingTool) => void;
	}

	let {
		lockAllDrawings = false,
		onLockAllDrawingsChange,
		activeTool,
		onSelect,
		magnetMode = DEFAULT_MAGNET_MODE,
		onMagnetModeChange
	}: Props = $props();
	let strengthOpen = $state(false);
	let magnetEl: HTMLDivElement | undefined = $state();
	const strengthMenuId = $props.id();

	function attachMagnet(element: HTMLDivElement) {
		magnetEl = element;
		const stop = (event: Event) => event.stopPropagation();
		for (const name of ['pointerdown', 'mousedown', 'wheel']) element.addEventListener(name, stop);
		return () => {
			magnetEl = undefined;
			for (const name of ['pointerdown', 'mousedown', 'wheel'])
				element.removeEventListener(name, stop);
		};
	}

	function dismissStrength(event: PointerEvent): void {
		if (event.target instanceof Node && !magnetEl?.contains(event.target)) strengthOpen = false;
	}

	function closeStrength(event: KeyboardEvent): void {
		if (event.key === 'Escape' && strengthOpen) {
			event.preventDefault();
			strengthOpen = false;
			magnetEl?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
		}
	}

	function handleKeyDown(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
		if (shouldSuppressChartShortcuts(event.target)) return;

		if (event.altKey && (event.code === 'KeyF' || event.key === 'f' || event.key === 'F')) {
			event.preventDefault();
			onSelect('fibonacci_retracement');
		}

		if (event.altKey && (event.code === 'KeyR' || event.key === 'r' || event.key === 'R')) {
			event.preventDefault();
			onSelect('rectangle');
		}
	}
</script>

<svelte:window
	onkeydown={(event: KeyboardEvent) => {
		closeStrength(event);
		handleKeyDown(event);
	}}
	onpointerdown={dismissStrength}
/>

<div
	class="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-canvas,#131722)] py-2"
	role="toolbar"
	aria-orientation="vertical"
	aria-label="Drawing tools"
	data-testid="drawing-toolbar"
>
	<button
		type="button"
		data-testid="tool-pointer"
		aria-label="Pointer tool"
		aria-pressed={activeTool === 'pointer'}
		title="Pointer"
		onclick={() => onSelect('pointer')}
		class="flex h-8 w-8 items-center justify-center rounded transition-colors {activeTool ===
		'pointer'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M3 2.5L12.5 8.5L8.2 9.4L6.4 13.5L3 2.5Z" />
		</svg>
	</button>

	<button
		type="button"
		data-testid="tool-rectangle"
		aria-label="Rectangle tool (Alt+R)"
		aria-pressed={activeTool === 'rectangle'}
		title="Rectangle (Alt+R)"
		onclick={() => onSelect('rectangle')}
		class="flex h-8 w-8 items-center justify-center rounded transition-colors {activeTool ===
		'rectangle'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<rect x="2.5" y="3.5" width="11" height="9" rx="1" />
		</svg>
	</button>

	<button
		type="button"
		data-testid="tool-fibonacci-retracement"
		aria-label="Fibonacci Retracement tool (Alt+F)"
		aria-pressed={activeTool === 'fibonacci_retracement'}
		title="Fibonacci Retracement (Alt+F)"
		onclick={() => onSelect('fibonacci_retracement')}
		class="flex h-8 w-8 items-center justify-center rounded transition-colors {activeTool ===
		'fibonacci_retracement'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			aria-hidden="true"
		>
			<path d="M2 3h12M2 7h12M2 10h12M2 13h12" />
			<path d="m2 13 12-10" stroke-dasharray="2 2" stroke-width="1" />
		</svg>
	</button>
	<button
		type="button"
		data-testid="tool-ray"
		aria-label="Ray tool"
		aria-pressed={activeTool === 'ray'}
		title="Ray"
		onclick={() => onSelect('ray')}
		class="flex h-8 w-8 items-center justify-center rounded transition-colors {activeTool === 'ray'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			aria-hidden="true"
		>
			<circle cx="3" cy="13" r="1.5" />
			<path d="M4 12 14 2" />
		</svg>
	</button>
	<button
		type="button"
		data-testid="tool-horizontal-line"
		aria-label="Horizontal Line tool"
		aria-pressed={activeTool === 'horizontal_line'}
		title="Horizontal Line"
		onclick={() => onSelect('horizontal_line')}
		class="flex h-8 w-8 items-center justify-center rounded transition-colors {activeTool ===
		'horizontal_line'
			? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
			: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
	>
		<svg
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			aria-hidden="true"
		>
			<path d="M2 8h4.5M9.5 8H14" />
			<circle cx="8" cy="8" r="1.5" />
		</svg>
	</button>
	<div class="my-1 h-px w-7 bg-[var(--ui-divider,#2a2e39)]"></div>
	<div class="relative" role="group" aria-label="Magnet Mode settings" {@attach attachMagnet}>
		<button
			type="button"
			aria-label="Magnet Mode"
			aria-pressed={magnetMode.enabled}
			title={`Magnet Mode: ${magnetMode.enabled ? 'On' : 'Off'} (${magnetMode.strength}). Hold Ctrl to invert.`}
			onclick={() => onMagnetModeChange?.({ ...magnetMode, enabled: !magnetMode.enabled })}
			class="flex h-8 w-8 items-center justify-center rounded {magnetMode.enabled
				? 'bg-[var(--ui-accent,#2962ff)]/25 text-[var(--ui-focus,#5b9cf6)]'
				: 'text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]'}"
		>
			<svg
				aria-hidden="true"
				width="18"
				height="18"
				viewBox="0 0 18 18"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
			>
				<path d="M3 3v6a6 6 0 0 0 12 0V3h-4v6a2 2 0 0 1-4 0V3Z M3 6h4 M11 6h4" />
			</svg>
		</button>
		<button
			type="button"
			aria-label="Magnet strength"
			aria-haspopup="menu"
			aria-expanded={strengthOpen}
			aria-controls={strengthMenuId}
			onclick={() => (strengthOpen = !strengthOpen)}
			class="flex h-4 w-8 items-center justify-center rounded text-[var(--ui-muted,#787b86)] hover:bg-[var(--ui-surface,#1e222d)] hover:text-[var(--ui-text,#d1d4dc)]"
		>
			<svg
				aria-hidden="true"
				width="12"
				height="12"
				viewBox="0 0 12 12"
				fill="none"
				stroke="currentColor"
			>
				<path d="m3 4 3 3 3-3" />
			</svg>
		</button>
		{#if strengthOpen}
			<div
				id={strengthMenuId}
				data-suppress-chart-shortcuts="true"
				role="menu"
				aria-label="Magnet strength"
				class="absolute top-0 left-full z-50 ml-2 w-36 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] p-1 shadow-xl"
			>
				{#each ['weak', 'strong'] as strength (strength)}
					<button
						type="button"
						role="menuitemradio"
						aria-checked={magnetMode.strength === strength}
						onclick={() => {
							onMagnetModeChange?.({ enabled: true, strength: strength as MagnetMode['strength'] });
							strengthOpen = false;
						}}
						class="block w-full rounded px-3 py-2 text-left text-xs hover:bg-[var(--ui-divider,#2a2e39)] {magnetMode.strength ===
						strength
							? 'text-[var(--ui-focus,#5b9cf6)]'
							: 'text-[var(--ui-text,#d1d4dc)]'}"
					>
						{strength === 'weak' ? 'Weak' : 'Strong'}
					</button>
				{/each}
			</div>
		{/if}
	</div>
	<button
		type="button"
		aria-label="Lock All Drawings"
		aria-pressed={lockAllDrawings}
		title="Lock All Drawings"
		data-suppress-chart-shortcuts="true"
		onpointerdown={(e) => e.stopPropagation()}
		onmousedown={(e) => e.stopPropagation()}
		onwheel={(e) => e.stopPropagation()}
		onclick={() => onLockAllDrawingsChange?.(!lockAllDrawings)}
		class="flex h-8 w-8 items-center justify-center rounded hover:bg-[var(--ui-divider,#2a2e39)] {lockAllDrawings
			? 'bg-[var(--ui-accent,#2962ff)] text-white'
			: 'text-[var(--ui-muted,#787b86)]'}"><LockIcon locked={lockAllDrawings} /></button
	>
</div>
