<script lang="ts">
	import type { DrawingTool } from '#lib/types/drawings.ts';
	import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';

	interface Props {
		activeTool: DrawingTool;
		onSelect: (tool: DrawingTool) => void;
	}

	let { activeTool, onSelect }: Props = $props();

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

<svelte:window onkeydown={handleKeyDown} />

<div
	class="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-[#2a2e39] bg-[#131722] py-2"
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
			? 'bg-[#2962ff]/25 text-[#5b9cf6]'
			: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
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
			? 'bg-[#2962ff]/25 text-[#5b9cf6]'
			: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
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
			? 'bg-[#2962ff]/25 text-[#5b9cf6]'
			: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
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
			? 'bg-[#2962ff]/25 text-[#5b9cf6]'
			: 'text-[#787b86] hover:bg-[#1e222d] hover:text-[#d1d4dc]'}"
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
</div>
