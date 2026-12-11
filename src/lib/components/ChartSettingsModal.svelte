<script lang="ts">
	import type { BackgroundMode, ChartAppearance } from '#lib/chart/appearance.ts';
	import SegmentedControl from './SegmentedControl.svelte';
	import SettingsDialog, { type SettingsTab } from './SettingsDialog.svelte';

	interface Props {
		appearance: ChartAppearance;
		onBackgroundModeChange: (mode: BackgroundMode) => void;
		onSolidColorChange: (color: string) => void;
		onGradientTopColorChange: (color: string) => void;
		onGradientBottomColorChange: (color: string) => void;
		onReset?: () => void;
		onClose: () => void;
	}

	let {
		appearance,
		onBackgroundModeChange,
		onSolidColorChange,
		onGradientTopColorChange,
		onGradientBottomColorChange,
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

	let activeTab = $state<'canvas' | 'candles'>('canvas');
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
	</div>

	<div
		role="tabpanel"
		id="chart-settings-title-panel-candles"
		aria-labelledby="chart-settings-title-tab-candles"
		hidden={activeTab !== 'candles'}
		class="space-y-3"
	>
		<p class="text-xs text-[#787b86]">
			Candle Body, Border, and Wick appearance controls will appear here.
		</p>
	</div>
</SettingsDialog>
