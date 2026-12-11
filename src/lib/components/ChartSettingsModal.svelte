<script lang="ts">
	import type {
		BackgroundMode,
		CandlePart,
		CandleSide,
		ChartAppearance,
		GridVisibilityMode
	} from '#lib/chart/appearance.ts';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import SettingsDialog, { type SettingsTab } from './SettingsDialog.svelte';

	interface Props {
		appearance: ChartAppearance;
		onBackgroundModeChange: (mode: BackgroundMode) => void;
		onSolidColorChange: (color: string) => void;
		onGradientTopColorChange: (color: string) => void;
		onGradientBottomColorChange: (color: string) => void;
		onGridModeChange: (mode: GridVisibilityMode) => void;
		onVerticalGridColorChange: (color: string) => void;
		onVerticalGridOpacityChange: (opacity: number) => void;
		onHorizontalGridColorChange: (color: string) => void;
		onHorizontalGridOpacityChange: (opacity: number) => void;
		onCandlePartEnabledChange: (part: CandlePart, enabled: boolean) => void;
		onCandlePartColorChange: (part: CandlePart, side: CandleSide, color: string) => void;
		onReset?: () => void;
		onClose: () => void;
	}

	let {
		appearance,
		onBackgroundModeChange,
		onSolidColorChange,
		onGradientTopColorChange,
		onGradientBottomColorChange,
		onGridModeChange,
		onVerticalGridColorChange,
		onVerticalGridOpacityChange,
		onHorizontalGridColorChange,
		onHorizontalGridOpacityChange,
		onCandlePartEnabledChange,
		onCandlePartColorChange,
		onReset = undefined,
		onClose
	}: Props = $props();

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
					onChange={onBackgroundModeChange}
				/>
			</div>

			{#if appearance.background.mode === 'solid'}
				<div class="flex items-center justify-between gap-3">
					<label for="chart-bg-solid-color" class="text-xs text-[#d1d4dc]">
						Background color
					</label>
					<div class="flex items-center gap-2">
						<input
							id="chart-bg-solid-color"
							type="color"
							data-testid="chart-bg-solid-color"
							aria-label="Background color"
							value={appearance.background.solidColor}
							oninput={(event) => onSolidColorChange(event.currentTarget.value)}
							onchange={(event) => onSolidColorChange(event.currentTarget.value)}
							class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6]"
						/>
						<span class="w-16 font-mono text-[11px] text-[#787b86]">
							{appearance.background.solidColor}
						</span>
					</div>
				</div>
			{:else}
				<div class="space-y-2.5">
					<div class="flex items-center justify-between gap-3">
						<label for="chart-bg-gradient-top" class="text-xs text-[#d1d4dc]">Top color</label>
						<div class="flex items-center gap-2">
							<input
								id="chart-bg-gradient-top"
								type="color"
								data-testid="chart-bg-gradient-top"
								aria-label="Top background color"
								value={appearance.background.gradientTopColor}
								oninput={(event) => onGradientTopColorChange(event.currentTarget.value)}
								onchange={(event) => onGradientTopColorChange(event.currentTarget.value)}
								class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6]"
							/>
							<span class="w-16 font-mono text-[11px] text-[#787b86]">
								{appearance.background.gradientTopColor}
							</span>
						</div>
					</div>
					<div class="flex items-center justify-between gap-3">
						<label for="chart-bg-gradient-bottom" class="text-xs text-[#d1d4dc]">
							Bottom color
						</label>
						<div class="flex items-center gap-2">
							<input
								id="chart-bg-gradient-bottom"
								type="color"
								data-testid="chart-bg-gradient-bottom"
								aria-label="Bottom background color"
								value={appearance.background.gradientBottomColor}
								oninput={(event) => onGradientBottomColorChange(event.currentTarget.value)}
								onchange={(event) => onGradientBottomColorChange(event.currentTarget.value)}
								class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6]"
							/>
							<span class="w-16 font-mono text-[11px] text-[#787b86]">
								{appearance.background.gradientBottomColor}
							</span>
						</div>
					</div>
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
					onChange={onGridModeChange}
				/>
			</div>

			<div class="space-y-2.5">
				<ColorSliderRow
					id="chart-grid-vertical-color"
					label="Vertical lines"
					color={appearance.grid.vertical.color}
					colorLabel="Vertical grid line color"
					colorTestId="chart-grid-vertical-color"
					onColorInput={onVerticalGridColorChange}
					onColorChange={onVerticalGridColorChange}
					value={appearance.grid.vertical.opacity}
					sliderLabel="Vertical grid line opacity"
					sliderTestId="chart-grid-vertical-opacity"
					valueTestId="chart-grid-vertical-opacity-value"
					onValueInput={onVerticalGridOpacityChange}
					onValueChange={onVerticalGridOpacityChange}
					disabled={!verticalGridEnabled}
				/>
				<ColorSliderRow
					id="chart-grid-horizontal-color"
					label="Horizontal lines"
					color={appearance.grid.horizontal.color}
					colorLabel="Horizontal grid line color"
					colorTestId="chart-grid-horizontal-color"
					onColorInput={onHorizontalGridColorChange}
					onColorChange={onHorizontalGridColorChange}
					value={appearance.grid.horizontal.opacity}
					sliderLabel="Horizontal grid line opacity"
					sliderTestId="chart-grid-horizontal-opacity"
					valueTestId="chart-grid-horizontal-opacity-value"
					onValueInput={onHorizontalGridOpacityChange}
					onValueChange={onHorizontalGridOpacityChange}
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
							onchange={(event) => onCandlePartEnabledChange(part.id, event.currentTarget.checked)}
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
							onCandlePartColorChange(part.id, 'bullish', event.currentTarget.value)}
						onchange={(event) =>
							onCandlePartColorChange(part.id, 'bullish', event.currentTarget.value)}
						class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6] disabled:cursor-not-allowed disabled:opacity-40"
					/>

					<input
						type="color"
						data-testid="candle-{part.id}-bearish"
						aria-label="{part.label} bearish color"
						disabled={!config.enabled}
						value={config.bearish}
						oninput={(event) =>
							onCandlePartColorChange(part.id, 'bearish', event.currentTarget.value)}
						onchange={(event) =>
							onCandlePartColorChange(part.id, 'bearish', event.currentTarget.value)}
						class="h-7 w-9 cursor-pointer rounded border border-[#363a45] bg-[#131722] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9cf6] disabled:cursor-not-allowed disabled:opacity-40"
					/>
				</div>
			{/each}
		</div>
	</div>
</SettingsDialog>
