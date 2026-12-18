<script lang="ts">
	import type {
		CandlePart,
		ChartAppearance,
		ChartAppearanceActions
	} from '#lib/chart/appearance.ts';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import SettingsDialog, { type SettingsTab } from './SettingsDialog.svelte';

	interface Props {
		appearance: ChartAppearance;
		actions: ChartAppearanceActions;
		onReset?: () => void;
		onClose: () => void;
	}

	let { appearance, actions, onReset = undefined, onClose }: Props = $props();

	const TABS: readonly SettingsTab[] = [
		{ id: 'canvas', label: 'Canvas' },
		{ id: 'candles', label: 'Candles' }
	];

	const BACKGROUND_MODE_OPTIONS = [
		{ value: 'solid' as const, label: 'Solid', testId: 'chart-bg-mode-solid' },
		{ value: 'gradient' as const, label: 'Vertical gradient', testId: 'chart-bg-mode-gradient' }
	];

	const GRID_MODE_OPTIONS = [
		{ value: 'both' as const, label: 'Both', testId: 'chart-grid-mode-both' },
		{ value: 'vertical' as const, label: 'Vertical only', testId: 'chart-grid-mode-vertical' },
		{
			value: 'horizontal' as const,
			label: 'Horizontal only',
			testId: 'chart-grid-mode-horizontal'
		},
		{ value: 'none' as const, label: 'None', testId: 'chart-grid-mode-none' }
	];

	const CANDLE_PARTS: readonly { id: CandlePart; label: string }[] = [
		{ id: 'body', label: 'Body' },
		{ id: 'border', label: 'Border' },
		{ id: 'wick', label: 'Wick' }
	];

	let activeTab = $state<'canvas' | 'candles'>('canvas');
	const verticalGridEnabled = $derived(
		appearance.grid.mode === 'both' || appearance.grid.mode === 'vertical'
	);
	const horizontalGridEnabled = $derived(
		appearance.grid.mode === 'both' || appearance.grid.mode === 'horizontal'
	);
</script>

{#snippet colorPickerRow(
	id: string,
	label: string,
	ariaLabel: string,
	value: string,
	onChange: (color: string) => void
)}
	<div class="flex items-center justify-between gap-3">
		<label for={id} class="text-xs text-[#d1d4dc]">{label}</label>
		<div class="flex items-center gap-2">
			<input
				{id}
				type="color"
				data-testid={id}
				aria-label={ariaLabel}
				{value}
				oninput={(event) => onChange(event.currentTarget.value)}
				onchange={(event) => onChange(event.currentTarget.value)}
				class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6]"
			/>
			<span class="w-16 font-mono text-[11px] text-[#787b86]">
				{value}
			</span>
		</div>
	</div>
{/snippet}

<SettingsDialog
	title="Chart Settings"
	titleId="chart-settings-title"
	closeLabel="Close Chart Settings"
	backdropTestId="chart-settings-backdrop"
	modalTestId="chart-settings-modal"
	size="md"
	tabs={TABS}
	{activeTab}
	onTabChange={(tabId) => {
		activeTab = tabId as 'canvas' | 'candles';
	}}
	{onReset}
	{onClose}
>
	<div
		role="tabpanel"
		id="chart-settings-title-panel-canvas"
		aria-labelledby="chart-settings-title-tab-canvas"
		hidden={activeTab !== 'canvas'}
		class="space-y-4"
	>
		<section class="space-y-3" aria-label="Background">
			<div class="space-y-1.5">
				<span class="block text-xs font-medium text-[#b2b5be]">Background</span>
				<SegmentedControl
					label="Background mode"
					options={BACKGROUND_MODE_OPTIONS}
					value={appearance.background.mode}
					onChange={actions.setBackgroundMode}
				/>
			</div>

			{#if appearance.background.mode === 'solid'}
				{@render colorPickerRow(
					'chart-bg-solid-color',
					'Background color',
					'Background color',
					appearance.background.solidColor,
					actions.setSolidColor
				)}
			{:else}
				<div class="space-y-2.5">
					{@render colorPickerRow(
						'chart-bg-gradient-top',
						'Top color',
						'Top background color',
						appearance.background.gradientTopColor,
						actions.setGradientTopColor
					)}
					{@render colorPickerRow(
						'chart-bg-gradient-bottom',
						'Bottom color',
						'Bottom background color',
						appearance.background.gradientBottomColor,
						actions.setGradientBottomColor
					)}
				</div>
			{/if}
		</section>

		<section class="space-y-3 border-t border-[#2a2e39] pt-4" aria-label="Grid lines">
			<div class="space-y-1.5">
				<span class="block text-xs font-medium text-[#b2b5be]">Grid lines</span>
				<SegmentedControl
					label="Grid visibility"
					options={GRID_MODE_OPTIONS}
					value={appearance.grid.mode}
					onChange={actions.setGridMode}
				/>
			</div>

			<div class="space-y-2.5">
				<ColorSliderRow
					id="chart-grid-vertical-color"
					label="Vertical lines"
					color={appearance.grid.vertical.color}
					colorLabel="Vertical grid line color"
					colorTestId="chart-grid-vertical-color"
					onColorInput={actions.setVerticalGridColor}
					onColorChange={actions.setVerticalGridColor}
					value={appearance.grid.vertical.opacity}
					sliderLabel="Vertical grid line opacity"
					sliderTestId="chart-grid-vertical-opacity"
					valueTestId="chart-grid-vertical-opacity-value"
					onValueInput={(value: number) => actions.setVerticalGridOpacity(value, true)}
					onValueChange={actions.setVerticalGridOpacity}
					disabled={!verticalGridEnabled}
				/>
				<ColorSliderRow
					id="chart-grid-horizontal-color"
					label="Horizontal lines"
					color={appearance.grid.horizontal.color}
					colorLabel="Horizontal grid line color"
					colorTestId="chart-grid-horizontal-color"
					onColorInput={actions.setHorizontalGridColor}
					onColorChange={actions.setHorizontalGridColor}
					value={appearance.grid.horizontal.opacity}
					sliderLabel="Horizontal grid line opacity"
					sliderTestId="chart-grid-horizontal-opacity"
					valueTestId="chart-grid-horizontal-opacity-value"
					onValueInput={(value: number) => actions.setHorizontalGridOpacity(value, true)}
					onValueChange={actions.setHorizontalGridOpacity}
					disabled={!horizontalGridEnabled}
				/>
			</div>
		</section>
	</div>

	<div
		role="tabpanel"
		id="chart-settings-title-panel-candles"
		aria-labelledby="chart-settings-title-tab-candles"
		hidden={activeTab !== 'candles'}
		class="space-y-3"
	>
		<div class="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 text-[11px] text-[#787b86]">
			<span>Element</span>
			<span class="w-9 text-center">Bullish</span>
			<span class="w-9 text-center">Bearish</span>
		</div>

		<div class="space-y-2.5">
			{#each CANDLE_PARTS as part (part.id)}
				{@const config = appearance.candles[part.id]}
				<div class="grid grid-cols-[1fr_auto_auto] items-center gap-x-4">
					<label class="flex cursor-pointer items-center gap-2 text-xs text-[#d1d4dc]">
						<input
							type="checkbox"
							data-testid="candle-{part.id}-enabled"
							checked={config.enabled}
							onchange={(event) =>
								actions.setCandlePartEnabled(part.id, event.currentTarget.checked)}
							class="rounded border-[#363a45] bg-[#131722] accent-[#2962ff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6]"
						/>
						<span>{part.label}</span>
					</label>

					<input
						type="color"
						data-testid="candle-{part.id}-bullish"
						aria-label="{part.label} bullish color"
						disabled={!config.enabled}
						value={config.bullish}
						oninput={(event) =>
							actions.setCandlePartColor(part.id, 'bullish', event.currentTarget.value)}
						onchange={(event) =>
							actions.setCandlePartColor(part.id, 'bullish', event.currentTarget.value)}
						class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6] disabled:cursor-not-allowed disabled:opacity-40"
					/>

					<input
						type="color"
						data-testid="candle-{part.id}-bearish"
						aria-label="{part.label} bearish color"
						disabled={!config.enabled}
						value={config.bearish}
						oninput={(event) =>
							actions.setCandlePartColor(part.id, 'bearish', event.currentTarget.value)}
						onchange={(event) =>
							actions.setCandlePartColor(part.id, 'bearish', event.currentTarget.value)}
						class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6] disabled:cursor-not-allowed disabled:opacity-40"
					/>
				</div>
			{/each}
		</div>
	</div>
</SettingsDialog>
