<script lang="ts">
	import DrawingTemplateControls from './DrawingTemplateControls.svelte';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import { DEFAULT_FIBONACCI_RETRACEMENT_STYLE } from '#lib/types/drawings.ts';
	import type {
		FibonacciRetracementDrawing,
		FibonacciRetracementStyle,
		Drawing
	} from '#lib/types/drawings.ts';
	import { formatTimestampForInput, parseTimestampFromInput } from '#lib/chart/timezone.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	let {
		drawing,
		onApplyTemplate,
		timezone,
		onPreviewStyle,
		onCommitPoints,
		onClose
	}: {
		drawing: FibonacciRetracementDrawing;
		onApplyTemplate: (template: DrawingTemplate<'fibonacci_retracement'>) => void;
		timezone: TimezoneMode;
		onPreviewStyle: (style: FibonacciRetracementStyle) => void;
		onCommitPoints: (points: Drawing['points']) => void;
		onClose: () => void;
	} = $props();
	const price1 = $derived(drawing.points[0].price);
	const price2 = $derived(drawing.points[1].price);
	const time1 = $derived(drawing.points[0].time);
	const time2 = $derived(drawing.points[1].time);
	let price1Input = $derived(String(price1));
	let price2Input = $derived(String(price2));
	let time1Input = $derived(formatTimestampForInput(time1, timezone));
	let time2Input = $derived(formatTimestampForInput(time2, timezone));
	let coordinatesError = $state('');
	function applyCoordinates(event: SubmitEvent) {
		event.preventDefault();
		const p1 = Number(price1Input),
			p2 = Number(price2Input);
		const t1 = parseTimestampFromInput(time1Input, timezone);
		const t2 = parseTimestampFromInput(time2Input, timezone);
		if (!Number.isFinite(p1) || p1 <= 0 || !Number.isFinite(p2) || p2 <= 0) {
			coordinatesError = 'Prices must be positive finite numbers.';
			return;
		}
		if (!t1.ok || !t2.ok) {
			coordinatesError = !t1.ok ? t1.error : !t2.ok ? t2.error : '';
			return;
		}
		coordinatesError = '';
		onCommitPoints([
			{ time: t1.value, price: p1 },
			{ time: t2.value, price: p2 }
		]);
	}
	const toggles = [
		['showTrendline', 'Show trendline'],
		['extendLeft', 'Extend Left'],
		['extendRight', 'Extend Right'],
		['reverse', 'Reverse'],
		['useSingleColor', 'Use one color'],
		['showLabels', 'Show labels'],
		['showPrices', 'Show prices']
	] as const;
	function patch(patch: Partial<FibonacciRetracementStyle>) {
		onPreviewStyle({ ...drawing.style, ...patch });
	}
	function patchLevel(
		index: number,
		patchValue: Partial<FibonacciRetracementStyle['levels'][number]>
	) {
		patch({
			levels: drawing.style.levels.map((level, i) =>
				i === index ? { ...level, ...patchValue } : level
			)
		});
	}
	function changeRatio(index: number, input: HTMLInputElement) {
		const ratio = Number(input.value);
		if (input.value.trim() && Number.isFinite(ratio)) patchLevel(index, { ratio });
		else input.value = String(drawing.style.levels[index].ratio);
	}
	function attachDialog(element: HTMLElement) {
		const previousFocus = document.activeElement;
		element.focus();
		const keydown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				onClose();
			} else if (event.key === 'Tab') {
				const controls = [
					...element.querySelectorAll<HTMLElement>(
						'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
					)
				];
				const first = controls[0],
					last = controls.at(-1);
				if (
					event.shiftKey &&
					(document.activeElement === first || document.activeElement === element)
				) {
					event.preventDefault();
					last?.focus();
				} else if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault();
					first?.focus();
				}
			}
		};
		window.addEventListener('keydown', keydown, true);
		return () => {
			window.removeEventListener('keydown', keydown, true);
			if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
		};
	}
</script>

<div
	role="presentation"
	data-testid="fibonacci-settings-backdrop"
	class="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4"
	onpointerdown={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
>
	<div
		{@attach attachDialog}
		role="dialog"
		aria-modal="true"
		aria-label="Fibonacci Retracement Settings"
		data-testid="fibonacci-settings-modal"
		data-suppress-chart-shortcuts="true"
		tabindex="-1"
		class="max-h-full w-full max-w-[460px] overflow-auto rounded-lg border border-[#363a45] bg-[#1e222d] p-4 text-xs text-[#d1d4dc] shadow-2xl"
	>
		<header class="mb-4 flex justify-between">
			<h2>Fibonacci Retracement Settings</h2>
			<button aria-label="Close settings" onclick={onClose}>×</button>
		</header>
		<DrawingTemplateControls
			type="fibonacci_retracement"
			style={drawing.style}
			onApply={onApplyTemplate}
		/>
		<section aria-label="Style" class="grid grid-cols-2 gap-3">
			{#each toggles as [key, label] (key)}
				<label class="flex items-center gap-2">
					<input
						type="checkbox"
						aria-label={label}
						checked={drawing.style[key]}
						onchange={(e) => patch({ [key]: e.currentTarget.checked })}
					/>{label}
				</label>
			{/each}
			<label>
				Line width <select
					aria-label="Line width"
					value={drawing.style.lineWidth}
					onchange={(e) => patch({ lineWidth: Number(e.currentTarget.value) })}
				>
					{#each [1, 2, 3, 4] as width (width)}<option value={width}>{width}px</option>{/each}
				</select>
			</label>
			<label>
				Background opacity <input
					type="range"
					aria-label="Background opacity"
					min="0"
					max="50"
					step="1"
					value={drawing.style.backgroundOpacity * 100}
					oninput={(e) => patch({ backgroundOpacity: Number(e.currentTarget.value) / 100 })}
				/>{Math.round(drawing.style.backgroundOpacity * 100)}%
			</label>
			<label>
				Single color <input
					type="color"
					aria-label="Single color"
					value={drawing.style.singleColor}
					oninput={(e) => patch({ singleColor: e.currentTarget.value })}
				/>
			</label>
			<label>
				Format <select
					aria-label="Label format"
					value={drawing.style.labelFormat}
					onchange={(e) => patch({ labelFormat: e.currentTarget.value as 'values' | 'percent' })}
				>
					<option value="values">Values</option><option value="percent">Percent</option>
				</select>
			</label>
			<label>
				Alignment <select
					aria-label="Label alignment"
					value={drawing.style.labelAlign}
					onchange={(e) => patch({ labelAlign: e.currentTarget.value as 'left' | 'right' })}
				>
					<option value="left">Left</option><option value="right">Right</option>
				</select>
			</label>
		</section>
		<section aria-label="Levels" class="mt-4 space-y-2">
			<h3 class="font-semibold">Levels</h3>
			{#each drawing.style.levels as level, i (i)}
				<div class="flex items-center gap-2">
					<input
						type="checkbox"
						aria-label="Level {i + 1} enabled"
						checked={level.enabled}
						onchange={(e) => patchLevel(i, { enabled: e.currentTarget.checked })}
					/>
					<input
						type="number"
						step="any"
						aria-label="Level {i + 1} ratio"
						value={level.ratio}
						onchange={(e) => changeRatio(i, e.currentTarget)}
						class="min-w-0 flex-1"
					/>
					<input
						type="color"
						aria-label="Level {i + 1} color"
						value={level.color}
						oninput={(e) => patchLevel(i, { color: e.currentTarget.value })}
					/>
					<button
						type="button"
						aria-label="Remove level {i + 1}"
						onclick={() =>
							patch({ levels: drawing.style.levels.filter((_, index) => index !== i) })}
					>
						Remove
					</button>
				</div>
			{/each}
			<div class="flex gap-3">
				<button
					type="button"
					aria-label="Add level"
					disabled={drawing.style.levels.length >= 24}
					onclick={() => {
						if (drawing.style.levels.length < 24)
							patch({
								levels: [
									...drawing.style.levels,
									{ ratio: 0, enabled: true, color: drawing.style.singleColor }
								]
							});
					}}
				>
					Add level
				</button>
				<button
					type="button"
					aria-label="Reset to defaults"
					onclick={() =>
						patch({
							levels: DEFAULT_FIBONACCI_RETRACEMENT_STYLE.levels.map((level) => ({ ...level }))
						})}
				>
					Reset to defaults
				</button>
			</div>
		</section>
		<section aria-label="Coordinates" class="mt-4 border-t border-[#363a45] pt-3">
			<div class="mb-2 flex justify-between">
				<h3 class="font-semibold">Coordinates</h3>
				<span data-testid="fibonacci-timezone">{timezone === 'utc' ? 'UTC' : 'Local'}</span>
			</div>
			<form onsubmit={applyCoordinates} class="space-y-3" novalidate>
				<fieldset class="grid grid-cols-2 gap-2">
					<legend>Point 1 (100%)</legend>
					<label>
						Price <input
							aria-label="Point 1 price"
							type="text"
							inputmode="decimal"
							bind:value={price1Input}
						/>
					</label>
					<label>
						Timestamp <input
							aria-label="Point 1 time"
							type="text"
							bind:value={time1Input}
							placeholder="YYYY-MM-DD HH:mm:ss"
						/>
					</label>
				</fieldset>
				<fieldset class="grid grid-cols-2 gap-2">
					<legend>Point 2 (0%)</legend>
					<label>
						Price <input
							aria-label="Point 2 price"
							type="text"
							inputmode="decimal"
							bind:value={price2Input}
						/>
					</label>
					<label>
						Timestamp <input
							aria-label="Point 2 time"
							type="text"
							bind:value={time2Input}
							placeholder="YYYY-MM-DD HH:mm:ss"
						/>
					</label>
				</fieldset>
				{#if coordinatesError}<p role="alert" class="text-[#ef5350]">{coordinatesError}</p>{/if}
				<button type="submit" aria-label="Apply Coordinates">Apply Coordinates</button>
			</form>
		</section>
	</div>
</div>

<style>
	input:not([type='checkbox']):not([type='color']):not([type='range']),
	select {
		width: 100%;
		min-width: 0;
		border: 1px solid #363a45;
		border-radius: 4px;
		background: #131722;
		padding: 4px 6px;
		color: #d1d4dc;
	}
	input[type='color'] {
		width: 28px;
		height: 24px;
		padding: 0;
		background: transparent;
	}
	label {
		min-width: 0;
	}
	button {
		border-radius: 4px;
		padding: 4px 8px;
		background: #2a2e39;
	}
	button:hover {
		background: #363a45;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	button[type='submit'] {
		background: #2962ff;
		color: white;
	}
	:focus-visible {
		outline: 2px solid #5b9cf6;
		outline-offset: 2px;
	}
</style>
