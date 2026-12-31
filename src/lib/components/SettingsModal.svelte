<script lang="ts">
	import { prefersReducedMotion } from 'svelte/motion';
	import type {
		CandlePart,
		ChartAppearance,
		ChartAppearanceActions
	} from '#lib/chart/appearance.ts';
	import type { ProviderSettingsClient } from '#lib/ipc/client.ts';
	import type { AppSkinPreferences, ProviderConfiguration } from '#lib/ipc/types.ts';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import DataProvidersPanel from './DataProvidersPanel.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import SettingsDialog, { type SettingsNavGroup } from './SettingsDialog.svelte';

	type SettingsSection = 'canvas' | 'candles' | 'skin' | 'providers';

	interface Props {
		appearance: ChartAppearance;
		appSkin?: AppSkinPreferences;
		onAppSkinChange?: (skin: AppSkinPreferences) => void;
		actions: ChartAppearanceActions;
		providerSettings: ProviderSettingsClient;
		catalogError?: string | null;
		initialSection?: SettingsSection;
		initialProviderConfiguration?: ProviderConfiguration;
		onOkxRegionChanged?: () => void;
		onProviderConfigurationApplied?: (config: ProviderConfiguration) => void;
		onProviderCredentialsCleared?: (config: ProviderConfiguration) => void;
		onReset?: () => void;
		onClose: () => void;
	}

	let {
		appearance,
		actions,
		providerSettings,
		catalogError,
		appSkin = { nightDrive: false, animateEffects: null },
		onAppSkinChange,
		initialSection = 'canvas',
		initialProviderConfiguration = undefined,
		onOkxRegionChanged,
		onProviderConfigurationApplied = undefined,
		onProviderCredentialsCleared = undefined,
		onReset = undefined,
		onClose
	}: Props = $props();

	const NAV_GROUPS: readonly SettingsNavGroup[] = [
		{
			id: 'appearance',
			label: 'Appearance',
			items: [
				{ id: 'canvas', label: 'Canvas' },
				{ id: 'candles', label: 'Candles' },
				{ id: 'skin', label: 'App Skin' }
			]
		},
		{
			id: 'market-data',
			label: 'Market Data',
			items: [{ id: 'providers', label: 'Data Providers' }]
		}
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

	function getInitialSection(): SettingsSection {
		return initialSection;
	}

	let activeSection = $state<SettingsSection>(getInitialSection());
	let providersMounted = $state(getInitialSection() === 'providers');

	const isChartAppearanceSection = $derived(
		activeSection === 'canvas' || activeSection === 'candles'
	);
	const verticalGridEnabled = $derived(
		appearance.grid.mode === 'both' || appearance.grid.mode === 'vertical'
	);
	const horizontalGridEnabled = $derived(
		appearance.grid.mode === 'both' || appearance.grid.mode === 'horizontal'
	);

	function handleSectionChange(sectionId: string): void {
		const next = sectionId as SettingsSection;
		activeSection = next;
		if (next === 'providers') {
			providersMounted = true;
		}
	}
</script>

{#snippet colorPickerRow(
	id: string,
	label: string,
	ariaLabel: string,
	value: string,
	onChange: (color: string) => void
)}
	<div class="flex items-center justify-between gap-3">
		<label for={id} class="text-xs text-[var(--ui-text,#d1d4dc)]">{label}</label>
		<div class="flex items-center gap-2">
			<input
				{id}
				type="color"
				data-testid={id}
				aria-label={ariaLabel}
				{value}
				oninput={(event) => onChange(event.currentTarget.value)}
				onchange={(event) => onChange(event.currentTarget.value)}
				class="h-7 w-9 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
			/>
			<span class="w-16 font-mono text-[11px] text-[var(--ui-muted,#787b86)]">
				{value}
			</span>
		</div>
	</div>
{/snippet}

<SettingsDialog
	title="Settings"
	titleId="settings-dialog-title"
	closeLabel="Close Settings"
	closeTestId="settings-close-btn"
	backdropTestId="settings-backdrop"
	modalTestId="settings-modal"
	size="lg"
	navGroups={NAV_GROUPS}
	activeTab={activeSection}
	onTabChange={handleSectionChange}
	onReset={isChartAppearanceSection ? onReset : undefined}
	resetDisabled={appSkin.nightDrive}
	{onClose}
>
	{#if appSkin.nightDrive && isChartAppearanceSection}
		<p class="mb-3 text-xs text-[var(--ui-muted,#787b86)]">
			Turn off Night Drive in App Skin to edit appearance.
		</p>
	{/if}

	<fieldset disabled={appSkin.nightDrive} class="min-w-0">
		<div
			role="tabpanel"
			id="settings-dialog-title-panel-canvas"
			aria-labelledby="settings-dialog-title-tab-canvas"
			hidden={activeSection !== 'canvas'}
			class="space-y-4"
		>
			<section class="space-y-3" aria-label="Background">
				<div class="space-y-1.5">
					<span class="block text-xs font-medium text-[var(--ui-secondary,#b2b5be)]"
						>Background</span
					>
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

			<section
				class="space-y-3 border-t border-[var(--ui-divider,#2a2e39)] pt-4"
				aria-label="Grid lines"
			>
				<div class="space-y-1.5">
					<span class="block text-xs font-medium text-[var(--ui-secondary,#b2b5be)]"
						>Grid lines</span
					>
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
			id="settings-dialog-title-panel-candles"
			aria-labelledby="settings-dialog-title-tab-candles"
			hidden={activeSection !== 'candles'}
			class="space-y-3"
		>
			<div
				class="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 text-[11px] text-[var(--ui-muted,#787b86)]"
			>
				<span>Element</span>
				<span class="w-9 text-center">Bullish</span>
				<span class="w-9 text-center">Bearish</span>
			</div>

			<div class="space-y-2.5">
				{#each CANDLE_PARTS as part (part.id)}
					{@const config = appearance.candles[part.id]}
					<div class="grid grid-cols-[1fr_auto_auto] items-center gap-x-4">
						<label
							class="flex cursor-pointer items-center gap-2 text-xs text-[var(--ui-text,#d1d4dc)]"
						>
							<input
								type="checkbox"
								data-testid="candle-{part.id}-enabled"
								checked={config.enabled}
								onchange={(event) =>
									actions.setCandlePartEnabled(part.id, event.currentTarget.checked)}
								class="rounded border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] accent-[var(--ui-accent,#2962ff)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)]"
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
							class="h-7 w-9 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)] disabled:cursor-not-allowed disabled:opacity-40"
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
							class="h-7 w-9 cursor-pointer rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ui-focus,#5b9cf6)] disabled:cursor-not-allowed disabled:opacity-40"
						/>
					</div>
				{/each}
			</div>
		</div>
	</fieldset>

	<div
		role="tabpanel"
		id="settings-dialog-title-panel-skin"
		aria-labelledby="settings-dialog-title-tab-skin"
		hidden={activeSection !== 'skin'}
		class="space-y-4"
	>
		<label class="flex items-center gap-2">
			<input
				type="checkbox"
				aria-label="Night Drive"
				checked={appSkin.nightDrive}
				onchange={(e) => onAppSkinChange?.({ ...appSkin, nightDrive: e.currentTarget.checked })}
			/>
			Night Drive
		</label>
		<label class="flex items-center gap-2">
			<input
				type="checkbox"
				aria-label="Animate effects"
				checked={appSkin.animateEffects ?? !prefersReducedMotion.current}
				onchange={(e) => onAppSkinChange?.({ ...appSkin, animateEffects: e.currentTarget.checked })}
			/>
			Animate effects
		</label>
		<p class="text-xs text-[var(--ui-muted,#787b86)]">
			Neon styling across the application. Your Chart Appearance and Indicator Appearance are
			preserved.
		</p>
	</div>

	<div
		role="tabpanel"
		id="settings-dialog-title-panel-providers"
		aria-labelledby="settings-dialog-title-tab-providers"
		hidden={activeSection !== 'providers'}
	>
		{#if catalogError}
			<p role="status" data-testid="settings-catalog-error" class="mb-3 text-xs text-amber-300">
				{catalogError}
			</p>
		{/if}
		{#if providersMounted}
			<DataProvidersPanel
				{providerSettings}
				initialConfiguration={initialProviderConfiguration}
				{onOkxRegionChanged}
				onConfigurationApplied={onProviderConfigurationApplied}
				onCredentialsCleared={onProviderCredentialsCleared}
			/>
		{/if}
	</div>
</SettingsDialog>
