<script lang="ts">
	import { onMount } from 'svelte';
	import { createChartAppearanceSettings } from '#lib/chart/appearance.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import ChartSettingsModal from '#lib/components/ChartSettingsModal.svelte';
	import ConnectionStatusBadge from '#lib/components/ConnectionStatusBadge.svelte';
	import DrawingToolbar from '#lib/components/DrawingToolbar.svelte';
	import IndicatorsMenu from '#lib/components/IndicatorsMenu.svelte';
	import InstrumentSwitcher from '#lib/components/InstrumentSwitcher.svelte';
	import ProviderSettingsModal from '#lib/components/ProviderSettingsModal.svelte';
	import SettingsGearIcon from '#lib/components/SettingsGearIcon.svelte';
	import TimeframeSelector from '#lib/components/TimeframeSelector.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import { createDrawingEditing, type DrawingPersistence } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createIndicatorSettings } from '#lib/indicators/settings.ts';
	import { createIpcDrawingPersistence } from '#lib/ipc/drawings.ts';
	import { createIpcDrawingTemplateCollection } from '#lib/ipc/drawingTemplates.ts';
	import { createIpcMarketData } from '#lib/ipc/market.ts';
	import {
		createIpcProviderSettings,
		type ProviderSettingsClient
	} from '#lib/ipc/providerSettings.ts';
	import type { LiveClient } from '#lib/live/client.ts';
	import {
		createMarketDataSession,
		type MarketDataAdapters,
		type MarketDataTransport
	} from '#lib/market/session.ts';
	import type { DrawingTool } from '#lib/types/drawings.ts';
	import {
		DEFAULT_INSTRUMENT,
		DEFAULT_TIMEFRAME,
		type Instrument,
		type Timeframe
	} from '#lib/types/market.ts';

	interface Props {
		transport?: MarketDataTransport;
		drawingPersistence?: DrawingPersistence;
		drawingTemplates?: DrawingTemplateCollection;
		providerSettings?: ProviderSettingsClient;
		createLiveClient?: MarketDataAdapters['createLiveClient'];
		initialInstrument?: string;
		initialTimeframe?: Timeframe;
	}

	function createDesktopPlaceholderLiveClient(): LiveClient {
		return {
			connect() {},
			subscribe() {},
			disconnect() {},
			getStatus: () => 'reconnecting'
		};
	}

	let {
		transport = createIpcMarketData(),
		drawingPersistence = createIpcDrawingPersistence(),
		drawingTemplates = createIpcDrawingTemplateCollection(),
		providerSettings = createIpcProviderSettings(),
		createLiveClient = createDesktopPlaceholderLiveClient,
		initialInstrument = DEFAULT_INSTRUMENT,
		initialTimeframe = DEFAULT_TIMEFRAME
	}: Props = $props();

	let timezone: TimezoneMode = $state('local');
	let chartSettingsOpen = $state(false);
	let providerSettingsOpen = $state(false);
	let activeTool = $state<DrawingTool>('pointer');

	const settings = createIndicatorSettings();
	const chartAppearance = createChartAppearanceSettings();

	function createInitialMarketSession() {
		return createMarketDataSession(
			{
				instrument: initialInstrument,
				timeframe: initialTimeframe,
				candles: [],
				stale: false,
				error: null,
				instruments: [],
				instrumentsStale: false
			},
			{
				transport,
				createLiveClient
			}
		);
	}

	function createInitialDrawingEditing() {
		return createDrawingEditing({
			instrument: initialInstrument,
			drawings: [],
			persistence: drawingPersistence
		});
	}

	const market = createInitialMarketSession();
	const editing = createInitialDrawingEditing();
	const selectedIsStock = $derived(!$market.selectedInstrument.startsWith('KRAKEN:'));

	onMount(() => {
		settings.restore();
		chartAppearance.restore();
		market.start();
		void market.refresh();
		void editing.loadInstrument($market.selectedInstrument);
		return () => market.dispose();
	});

	function handleTimeframeSelect(timeframe: Timeframe): void {
		const instrument = $market.selectedInstrument;
		void market.select({ instrument, timeframe });
	}

	function handleSelectInstrument(selected: Instrument): void {
		const instrument = selected.id;
		const timeframe = $market.selectedTimeframe;
		const instrumentChanged = instrument !== $market.selectedInstrument;
		void market.select({
			instrument,
			timeframe,
			priceDecimals: selected.priceDecimals,
			volumeDecimals: selected.volumeDecimals
		});
		if (instrumentChanged) {
			activeTool = 'pointer';
			void editing.loadInstrument(instrument);
		}
	}

	function handleSwitchToDefaultKraken(): void {
		const timeframe = $market.selectedTimeframe;
		void market.select({ instrument: DEFAULT_INSTRUMENT, timeframe });
		activeTool = 'pointer';
		void editing.loadInstrument(DEFAULT_INSTRUMENT);
	}

	function handleProviderConfigurationChanged(): void {
		if (selectedIsStock) {
			void market.refresh();
		}
	}
</script>

<div
	class="relative flex h-screen w-screen flex-col bg-[#131722] text-[#d1d4dc]"
	data-testid="desktop-chart-page"
	data-selected-instrument={$market.selectedInstrument}
	data-selected-timeframe={$market.selectedTimeframe}
	data-loaded-instrument={$market.loadedInstrument}
	data-loaded-timeframe={$market.loadedTimeframe}
	data-candle-count={$market.candles.length}
	data-drawing-count={$editing.drawings.length}
	data-stale={$market.stale ? 'true' : 'false'}
>
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[#2a2e39] px-3 text-sm"
	>
		<div class="flex items-center gap-3">
			<InstrumentSwitcher
				activeInstrument={$market.selectedInstrument}
				instruments={$market.instruments}
				loading={$market.loadingInstruments}
				stale={$market.instrumentsStale}
				usStocksAvailable={$market.providers.alpaca?.available ??
					$market.instruments.some((i) => i.assetClass === 'us_equity')}
				usStocksUnavailableReason={$market.providers.alpaca?.reason}
				onSelect={handleSelectInstrument}
				onOpen={() => market.ensureInstrumentsLoaded()}
				onConfigureAlpaca={() => {
					providerSettingsOpen = true;
				}}
			/>
			<TimeframeSelector timeframe={$market.selectedTimeframe} onSelect={handleTimeframeSelect} />
			<IndicatorsMenu
				rsiEnabled={$settings.rsi.enabled}
				rsiLength={$settings.rsi.length}
				bollingerEnabled={$settings.bollinger.enabled}
				bollingerLength={$settings.bollinger.length}
				bollingerMultiplier={$settings.bollinger.multiplier}
				onToggleRsi={settings.toggleRsi}
				onToggleBollinger={settings.toggleBollinger}
			/>
			{#if $market.loadingTimeframe !== null}
				<span class="text-xs text-[#787b86]" data-testid="timeframe-loading">Loading…</span>
			{:else if $market.loadingInstrument}
				<span class="text-xs text-[#787b86]" data-testid="loading-candles">Loading…</span>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			<button
				type="button"
				data-testid="provider-settings-btn"
				aria-label="Provider Settings"
				title="Configure Alpaca Market Data"
				aria-haspopup="dialog"
				aria-expanded={providerSettingsOpen}
				onclick={() => {
					providerSettingsOpen = !providerSettingsOpen;
				}}
				class="inline-flex h-7 items-center rounded border px-2 text-xs font-medium transition-colors focus-visible:border-[#2962ff] focus-visible:outline-none {providerSettingsOpen
					? 'border-[#2962ff] bg-[#2a2e39] text-white'
					: 'border-[#2a2e39] bg-[#1e222d] text-[#d1d4dc] hover:border-[#363a45] hover:bg-[#2a2e39] hover:text-white'}"
			>
				Alpaca
			</button>
			<button
				type="button"
				data-testid="chart-settings-btn"
				aria-label="Chart Settings"
				title="Chart Settings"
				aria-haspopup="dialog"
				aria-expanded={chartSettingsOpen}
				onclick={() => {
					chartSettingsOpen = !chartSettingsOpen;
				}}
				class="inline-flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:border-[#2962ff] focus-visible:outline-none {chartSettingsOpen
					? 'border-[#2962ff] bg-[#2a2e39] text-white'
					: 'border-[#2a2e39] bg-[#1e222d] text-[#d1d4dc] hover:border-[#363a45] hover:bg-[#2a2e39] hover:text-white'}"
			>
				<SettingsGearIcon />
			</button>
			<ConnectionStatusBadge status={$market.status} error={$market.error} />
		</div>
	</header>

	<main class="relative flex min-h-0 flex-1">
		{#if $editing.loadError}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				role="alert"
				data-testid="drawing-load-error"
				data-suppress-chart-shortcuts="true"
				onpointerdown={(e) => e.stopPropagation()}
				onmousedown={(e) => e.stopPropagation()}
				onwheel={(e) => e.stopPropagation()}
				class="absolute top-3 left-1/2 z-60 flex -translate-x-1/2 items-center gap-3 rounded border border-[#ef5350] bg-[#1e222d] px-4 py-2 text-xs text-[#d1d4dc] shadow-lg"
			>
				<span>Unable to load Drawings: {$editing.loadError}</span>
				<button
					type="button"
					data-testid="drawing-load-retry"
					class="rounded bg-[#2962ff] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#1e53e5]"
					onclick={() => void editing.loadInstrument($market.selectedInstrument)}
				>
					Retry
				</button>
			</div>
		{/if}
		{#if $editing.creationError || $editing.updateError || $editing.deletionError}
			<div
				role="alert"
				data-testid={$editing.creationError
					? 'drawing-creation-error'
					: $editing.deletionError
						? 'drawing-deletion-error'
						: 'drawing-update-error'}
				class="absolute bottom-4 left-1/2 z-60 -translate-x-1/2 rounded border border-[#f23645] bg-[#1e222d] px-4 py-2 text-sm text-white"
			>
				{$editing.creationError ?? $editing.deletionError ?? $editing.updateError}
			</div>
		{/if}
		<DrawingToolbar
			{activeTool}
			onSelect={(tool: DrawingTool) => {
				activeTool = tool;
				if (tool !== 'pointer') {
					editing.select(null);
				}
			}}
		/>
		<div class="relative min-h-0 min-w-0 flex-1">
			{#if $market.loadingInstrument}
				<div
					class="flex h-full w-full items-center justify-center text-sm text-[#787b86]"
					role="status"
				>
					Loading {$market.selectedInstrument}…
				</div>
			{:else if $market.candles.length === 0 && $market.error}
				<div
					class="flex h-full w-full items-center justify-center p-6 text-center"
					data-testid="market-error-panel"
				>
					<div class="max-w-md rounded border border-[#2a2e39] bg-[#1e222d] p-4">
						<p class="font-medium text-white">
							Unable to load {$market.selectedInstrument} ({$market.selectedTimeframe})
						</p>
						<p class="mt-1 text-xs text-[#787b86]">{$market.error}</p>
						<div class="mt-3 flex flex-wrap items-center justify-center gap-2">
							{#if selectedIsStock}
								<button
									type="button"
									data-testid="configure-alpaca-to-continue-btn"
									class="rounded bg-[#2962ff] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1e53e5]"
									onclick={() => {
										providerSettingsOpen = true;
									}}
								>
									Configure Alpaca to continue
								</button>
								<button
									type="button"
									data-testid="switch-to-kraken-btn"
									class="rounded border border-[#363a45] bg-[#131722] px-3 py-1.5 text-xs font-medium text-[#d1d4dc] hover:border-[#4b5162] hover:text-white"
									onclick={handleSwitchToDefaultKraken}
								>
									Switch to BTC/USD
								</button>
							{/if}
							<button
								type="button"
								class="rounded px-3 py-1.5 text-xs font-medium {selectedIsStock
									? 'border border-[#363a45] bg-[#131722] text-[#d1d4dc] hover:border-[#4b5162] hover:text-white'
									: 'bg-[#2962ff] text-white hover:bg-[#1e53e5]'}"
								onclick={() => void market.refresh()}
							>
								Retry
							</button>
						</div>
					</div>
				</div>
			{:else}
				<CandlestickChart
					candles={$market.candles}
					chartAppearance={$chartAppearance}
					indicatorSettings={$settings}
					onBollingerLengthChange={settings.setBollingerLength}
					onBollingerMultiplierChange={settings.setBollingerMultiplier}
					onBollingerReset={settings.resetBollinger}
					onRsiLengthChange={settings.setRsiLength}
					onRsiSwingStrengthChange={settings.setRsiSwingStrength}
					onRsiMaxPatternSpanChange={settings.setRsiMaxPatternSpan}
					onRsiDivergenceToggle={settings.toggleRsiDivergence}
					onRsiFailureSwingsToggle={settings.toggleRsiFailureSwings}
					onRsiThresholdsChange={settings.setRsiThresholds}
					onRsiAppearanceChange={settings.setRsiAppearance}
					onRsiReset={settings.resetRsi}
					instrument={$market.loadedInstrument}
					timeframe={$market.loadedTimeframe}
					priceDecimals={$market.priceDecimals}
					volumeDecimals={$market.volumeDecimals}
					assetClass={$market.instruments.find((item) => item.id === $market.loadedInstrument)
						?.assetClass}
					stale={$market.stale}
					showCountdown={$market.status !== 'market_closed'}
					{timezone}
					{editing}
					templateCollection={drawingTemplates}
					{activeTool}
					onActiveToolChange={(tool: DrawingTool) => {
						activeTool = tool;
					}}
				/>
			{/if}
		</div>
	</main>

	<footer
		class="flex h-8 shrink-0 items-center justify-between border-t border-[#2a2e39] px-3 text-xs"
		data-testid="chart-bottom-bar"
	>
		<div class="flex items-center gap-2">
			<TimezoneToggle bind:value={timezone} />
		</div>
	</footer>

	{#if chartSettingsOpen}
		<ChartSettingsModal
			appearance={$chartAppearance}
			actions={chartAppearance}
			onReset={chartAppearance.reset}
			onClose={() => {
				chartSettingsOpen = false;
			}}
		/>
	{/if}

	{#if providerSettingsOpen}
		<ProviderSettingsModal
			{providerSettings}
			onConfigurationApplied={handleProviderConfigurationChanged}
			onCredentialsCleared={handleProviderConfigurationChanged}
			onClose={() => {
				providerSettingsOpen = false;
			}}
		/>
	{/if}
</div>
