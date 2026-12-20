<script lang="ts">
	import DrawingLockControl from './DrawingLockControl.svelte';
	import DrawingTemplateControls from './DrawingTemplateControls.svelte';
	import SettingsDialog from './SettingsDialog.svelte';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import DrawingCoordinatesForm from './DrawingCoordinatesForm.svelte';
	import CloseIcon from './CloseIcon.svelte';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import { DEFAULT_FIBONACCI_RETRACEMENT_STYLE } from '#lib/types/drawings.ts';
	import type {
		FibonacciRetracementDrawing,
		FibonacciRetracementStyle,
		Drawing
	} from '#lib/types/drawings.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';

	interface Props {
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		drawing: FibonacciRetracementDrawing;
		timezone: TimezoneMode;
		priceDecimals?: number;
		identityReplacement?: { temporaryId: string; savedId: string } | null;
		onApplyTemplate: (template: DrawingTemplate<'fibonacci_retracement'>) => void;
		templateCollection?: DrawingTemplateCollection;
		onPreviewStyle: (style: FibonacciRetracementStyle, deferSave?: boolean) => void;
		onCommitStyle: (style: FibonacciRetracementStyle) => void;
		onCommitPoints: (points: Drawing['points']) => void;
		onClose: () => void;
	}

	let {
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		drawing,
		timezone,
		priceDecimals = undefined,
		identityReplacement = null,
		onApplyTemplate,
		templateCollection = undefined,
		onPreviewStyle,
		onCommitStyle,
		onCommitPoints,
		onClose
	}: Props = $props();

	const TABS = [
		{ id: 'style', label: 'Style' },
		{ id: 'levels', label: 'Levels' },
		{ id: 'coordinates', label: 'Coordinates' }
	] as const;

	const LINE_WIDTH_OPTIONS = [
		{ value: 1, label: '1px' },
		{ value: 2, label: '2px' },
		{ value: 3, label: '3px' },
		{ value: 4, label: '4px' }
	] as const;

	const LABEL_FORMAT_OPTIONS = [
		{ value: 'values' as const, label: 'Values' },
		{ value: 'percent' as const, label: 'Percent' }
	] as const;

	const LABEL_ALIGN_OPTIONS = [
		{ value: 'left' as const, label: 'Left' },
		{ value: 'right' as const, label: 'Right' }
	] as const;

	const toggles = [
		['showTrendline', 'Show trendline'],
		['extendLeft', 'Extend Left'],
		['extendRight', 'Extend Right'],
		['reverse', 'Reverse'],
		['useSingleColor', 'Use one color'],
		['showLabels', 'Show labels'],
		['showPrices', 'Show prices']
	] as const;

	let activeTab = $state<'style' | 'levels' | 'coordinates'>('style');

	function patch(nextPatch: Partial<FibonacciRetracementStyle>): void {
		onPreviewStyle({ ...drawing.style, ...nextPatch });
	}

	function patchLevel(
		index: number,
		patchValue: Partial<FibonacciRetracementStyle['levels'][number]>
	): void {
		patch({
			levels: drawing.style.levels.map((level, i) =>
				i === index ? { ...level, ...patchValue } : level
			)
		});
	}

	function changeRatio(index: number, input: HTMLInputElement): void {
		const ratio = Number(input.value);
		if (input.value.trim() && Number.isFinite(ratio)) {
			patchLevel(index, { ratio });
		} else {
			input.value = String(drawing.style.levels[index].ratio);
		}
	}

	function handleResetAll(): void {
		onCommitStyle({
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			levels: DEFAULT_FIBONACCI_RETRACEMENT_STYLE.levels.map((level) => ({ ...level }))
		});
	}

	function handleResetLevels(): void {
		patch({
			levels: DEFAULT_FIBONACCI_RETRACEMENT_STYLE.levels.map((level) => ({ ...level }))
		});
	}
</script>

<SettingsDialog
	resetDisabled={locked}
	title="Fibonacci Retracement Settings"
	titleId="fibonacci-settings-title"
	closeLabel="Close settings"
	backdropTestId="fibonacci-settings-backdrop"
	modalTestId="fibonacci-settings-modal"
	drawingId={drawing.id}
	size="md"
	tabs={TABS}
	{activeTab}
	onTabChange={(tabId) => {
		activeTab = tabId as 'style' | 'levels' | 'coordinates';
	}}
	onReset={handleResetAll}
	{onClose}
>
	<div class="mb-4 flex items-center justify-between text-xs text-[var(--ui-muted,#787b86)]">
		<span>{locked ? 'Drawing locked — read-only' : 'Drawing Lock'}</span>
		<DrawingLockControl {locked} {lockAllDrawings} onToggle={onToggleLock} />
	</div>
	<DrawingTemplateControls
		type="fibonacci_retracement"
		style={drawing.style}
		onApply={onApplyTemplate}
		collection={templateCollection}
		readOnly={locked}
	/>
	<fieldset disabled={locked} class="min-w-0 border-0 p-0">
		<div
			role="tabpanel"
			id="fibonacci-settings-title-panel-style"
			aria-labelledby="fibonacci-settings-title-tab-style"
			hidden={activeTab !== 'style'}
			class="space-y-4"
		>
			<section aria-label="Style" class="space-y-3">
				<div class="grid grid-cols-2 gap-x-3 gap-y-2">
					{#each toggles as [key, label] (key)}
						<label
							class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ui-text,#d1d4dc)]"
						>
							<input
								type="checkbox"
								aria-label={label}
								checked={drawing.style[key]}
								onchange={(event) => patch({ [key]: event.currentTarget.checked })}
								class="rounded border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] accent-[var(--ui-accent,#2962ff)]"
							/>
							{label}
						</label>
					{/each}
				</div>

				<hr class="border-[var(--ui-divider,#2a2e39)]" />

				<div class="space-y-2.5">
					<div
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]"
					>
						<label
							for="fibonacci-single-color"
							class="text-xs {drawing.style.useSingleColor
								? 'text-[var(--ui-text,#d1d4dc)]'
								: 'text-[var(--ui-muted,#787b86)]'}"
						>
							Single color
						</label>
						<div class="flex items-center gap-2">
							<input
								id="fibonacci-single-color"
								type="color"
								aria-label="Single color"
								disabled={!drawing.style.useSingleColor}
								value={drawing.style.singleColor}
								oninput={(event) => patch({ singleColor: event.currentTarget.value })}
								class="h-6 w-6 shrink-0 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-40"
							/>
							{#if !drawing.style.useSingleColor}
								<span class="text-[11px] text-[var(--ui-muted,#787b86)]"
									>Enable “Use one color” to apply</span
								>
							{/if}
						</div>
					</div>

					<ColorSliderRow
						id="fibonacci-bg-opacity"
						label="Background opacity"
						showColor={false}
						value={drawing.style.backgroundOpacity * 100}
						color={drawing.style.useSingleColor
							? drawing.style.singleColor
							: drawing.style.levels.find((level) => level.enabled)?.color}
						sliderLabel="Background opacity"
						onValueInput={(pct) =>
							onPreviewStyle({ ...drawing.style, backgroundOpacity: pct / 100 }, true)}
						onValueChange={(pct) =>
							onCommitStyle({ ...drawing.style, backgroundOpacity: pct / 100 })}
					/>

					<div
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]"
					>
						<span class="text-xs text-[var(--ui-text,#d1d4dc)]">Line width</span>
						<SegmentedControl
							label="Line width"
							options={LINE_WIDTH_OPTIONS}
							value={drawing.style.lineWidth}
							onChange={(lineWidth: number) => patch({ lineWidth })}
						/>
					</div>

					<div
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]"
					>
						<span class="text-xs text-[var(--ui-text,#d1d4dc)]">Label format</span>
						<SegmentedControl
							label="Label format"
							options={LABEL_FORMAT_OPTIONS}
							value={drawing.style.labelFormat}
							onChange={(labelFormat: 'values' | 'percent') => patch({ labelFormat })}
						/>
					</div>

					<div
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]"
					>
						<span class="text-xs text-[var(--ui-text,#d1d4dc)]">Label alignment</span>
						<SegmentedControl
							label="Label alignment"
							options={LABEL_ALIGN_OPTIONS}
							value={drawing.style.labelAlign}
							onChange={(labelAlign: 'left' | 'right') => patch({ labelAlign })}
						/>
					</div>
				</div>
			</section>
		</div>

		<div
			role="tabpanel"
			id="fibonacci-settings-title-panel-levels"
			aria-labelledby="fibonacci-settings-title-tab-levels"
			hidden={activeTab !== 'levels'}
			class="space-y-3"
		>
			<section aria-label="Levels" class="space-y-2">
				{#if drawing.style.useSingleColor}
					<p class="text-[11px] text-[var(--ui-muted,#787b86)]">
						Per-level colors are overridden while “Use one color” is active.
					</p>
				{/if}

				<div class="space-y-1.5">
					{#each drawing.style.levels as level, i (i)}
						<div class="flex items-center gap-2">
							<input
								type="checkbox"
								aria-label="Level {i + 1} enabled"
								checked={level.enabled}
								onchange={(event) => patchLevel(i, { enabled: event.currentTarget.checked })}
								class="rounded border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] accent-[var(--ui-accent,#2962ff)]"
							/>
							<input
								type="number"
								step="any"
								aria-label="Level {i + 1} ratio"
								value={level.ratio}
								onchange={(event) => changeRatio(i, event.currentTarget)}
								class="min-w-0 flex-1 rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
							/>
							<input
								type="color"
								aria-label="Level {i + 1} color"
								value={level.color}
								oninput={(event) => patchLevel(i, { color: event.currentTarget.value })}
								class="h-6 w-6 shrink-0 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-transparent p-0 transition-opacity {drawing
									.style.useSingleColor
									? 'opacity-40'
									: ''}"
							/>
							<button
								type="button"
								aria-label="Remove level {i + 1}"
								title="Remove level"
								onclick={() =>
									patch({ levels: drawing.style.levels.filter((_, index) => index !== i) })}
								class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--ui-muted,#787b86)] transition-colors hover:bg-[#ef5350]/20 hover:text-[#ef5350] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
							>
								<CloseIcon />
							</button>
						</div>
					{/each}
				</div>

				<div class="flex items-center gap-2 pt-1">
					<button
						type="button"
						aria-label="Add level"
						disabled={drawing.style.levels.length >= 24}
						onclick={() => {
							if (drawing.style.levels.length < 24) {
								patch({
									levels: [
										...drawing.style.levels,
										{ ratio: 0, enabled: true, color: drawing.style.singleColor }
									]
								});
							}
						}}
						class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs font-medium text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
					>
						Add level
					</button>
					<button
						type="button"
						aria-label="Reset levels"
						onclick={handleResetLevels}
						class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs font-medium text-[var(--ui-secondary,#b2b5be)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white"
					>
						Reset levels
					</button>
					<span class="ml-auto font-mono text-[11px] text-[var(--ui-muted,#787b86)]">
						{drawing.style.levels.length}/24
					</span>
				</div>
			</section>
		</div>

		<div
			role="tabpanel"
			id="fibonacci-settings-title-panel-coordinates"
			aria-labelledby="fibonacci-settings-title-tab-coordinates"
			hidden={activeTab !== 'coordinates'}
		>
			<DrawingCoordinatesForm
				drawingId={drawing.id}
				points={drawing.points}
				{timezone}
				{priceDecimals}
				{identityReplacement}
				pointLabels={['Point 1 (100%)', 'Point 2 (0%)']}
				timezoneTestId="fibonacci-timezone"
				price1Label="Point 1 price"
				price2Label="Point 2 price"
				time1Label="Point 1 time"
				time2Label="Point 2 time"
				showHeading={false}
				{onCommitPoints}
			/>
		</div>
	</fieldset>
</SettingsDialog>
