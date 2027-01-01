<script lang="ts">
	import NightDriveEffects from './NightDriveEffects.svelte';
	import '#lib/skin/skin.css';
	import type { MagnetMode } from '#lib/chart/magnet.ts';
	import { onMount } from 'svelte';
	import { createChartAppearanceSettings } from '#lib/chart/appearance.ts';
	import type { PriceScalePreferences } from '#lib/chart/preferences.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import CandlestickChart from '#lib/components/CandlestickChart.svelte';
	import CloseGuardDialog from '#lib/components/CloseGuardDialog.svelte';
	import ConnectionStatusBadge from '#lib/components/ConnectionStatusBadge.svelte';
	import DrawingToolbar from '#lib/components/DrawingToolbar.svelte';
	import IndicatorsMenu from '#lib/components/IndicatorsMenu.svelte';
	import InstrumentSwitcher from '#lib/components/InstrumentSwitcher.svelte';
	import SettingsGearIcon from '#lib/components/SettingsGearIcon.svelte';
	import SettingsModal from '#lib/components/SettingsModal.svelte';
	import TimeframeSelector from '#lib/components/TimeframeSelector.svelte';
	import TimezoneToggle from '#lib/components/TimezoneToggle.svelte';
	import { isChartExpression, parseResolvedExpression } from '#lib/expressions/index.ts';
	import { createDrawingEditing, type DrawingPersistence } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createIndicatorSettings } from '#lib/indicators/settings.ts';
	import type { ProviderSettingsClient } from '#lib/ipc/client.ts';
	import { prepareShutdown as defaultPrepareShutdown } from '#lib/ipc/client.ts';
	import type {
		AppSkinPreferences,
		DesktopPreferences,
		PrepareShutdownResult
	} from '#lib/ipc/types.ts';
	import {
		createPendingWriteTracker,
		createShutdownCoordinator,
		DEFAULT_SHUTDOWN_DEADLINE_MS,
		trackDrawingTemplateWrites,
		trackProviderSettingsWrites
	} from '#lib/lifecycle/shutdown.ts';
	import {
		createDesktopWindowCloseBridge,
		type WindowCloseBridge
	} from '#lib/lifecycle/windowClose.ts';
	import {
		createMarketDataSession,
		type MarketDataAdapters,
		type MarketDataTransport
	} from '#lib/market/session.ts';
	import type { DesktopPreferencesManager } from '#lib/preferences/desktop.ts';
	import type { DrawingTool } from '#lib/types/drawings.ts';
	import {
		DEFAULT_INSTRUMENT,
		isAlpacaStock,
		type Instrument,
		type Timeframe
	} from '#lib/types/market.ts';

	interface Props {
		initialPreferences: DesktopPreferences;
		preferencesManager: DesktopPreferencesManager;
		transport: MarketDataTransport;
		drawingPersistence: DrawingPersistence;
		drawingTemplates: DrawingTemplateCollection;
		providerSettings: ProviderSettingsClient;
		createLiveClient: MarketDataAdapters['createLiveClient'];
		prepareShutdown?: () => Promise<PrepareShutdownResult>;
		windowCloseBridge?: WindowCloseBridge;
		shutdownDeadlineMs?: number;
		onOpenProviderSettings?: () => void;
	}

	let {
		initialPreferences,
		preferencesManager,
		transport,
		drawingPersistence,
		drawingTemplates,
		providerSettings,
		createLiveClient,
		prepareShutdown = defaultPrepareShutdown,
		windowCloseBridge = createDesktopWindowCloseBridge(),
		shutdownDeadlineMs = DEFAULT_SHUTDOWN_DEADLINE_MS,
		onOpenProviderSettings
	}: Props = $props();

	type SettingsSection = 'canvas' | 'candles' | 'skin' | 'providers';

	let switcherRef: { openMenu: () => Promise<void> } | undefined = $state();
	let timezone = $state<TimezoneMode>(getInitialPreferences().timezone);
	let settingsOpen = $state(false);
	let settingsInitialSection = $state<SettingsSection>('canvas');

	function getInitialPreferences(): DesktopPreferences {
		return initialPreferences;
	}

	const restored = getInitialPreferences();

	const settings = createIndicatorSettings(null, {
		initial: restored.indicatorPreferences,
		onChange: (indicatorPreferences) => {
			preferencesManager.update((current) => ({ ...current, indicatorPreferences }));
		}
	});

	const chartAppearance = createChartAppearanceSettings(null, {
		initial: restored.chartAppearance,
		onChange: (appearance) => {
			preferencesManager.update((current) => ({ ...current, chartAppearance: appearance }));
		}
	});

	function createInitialMarketSession() {
		return createMarketDataSession(
			{
				instrument: restored.instrument,
				timeframe: restored.timeframe,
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
			instrument: restored.instrument,
			drawings: [],
			persistence: drawingPersistence,
			storage: null,
			initialDrawingDefaults: restored.drawingDefaults,
			onDrawingDefaultsChange: (drawingDefaults) => {
				preferencesManager.update((current) => ({ ...current, drawingDefaults }));
			}
		});
	}

	const market = createInitialMarketSession();
	const editing = createInitialDrawingEditing();
	$effect(() => editing.setLockAllDrawings($preferencesManager.preferences.lockAllDrawings));
	const writeTracker = createPendingWriteTracker();
	const trackedDrawingTemplates = $derived(
		trackDrawingTemplateWrites(drawingTemplates, writeTracker)
	);
	const trackedProviderSettings = $derived(
		trackProviderSettingsWrites(providerSettings, writeTracker)
	);
	const selectedExpression = $derived(parseResolvedExpression($market.selectedInstrument));
	const selectedIsExpression = $derived(isChartExpression($market.selectedInstrument));
	const loadedIsExpression = $derived(isChartExpression($market.loadedInstrument));
	const selectedHasOkx = $derived(
		selectedExpression
			? selectedExpression.instruments.some((id) => id.startsWith('OKX:'))
			: $market.selectedInstrument.startsWith('OKX:')
	);
	const selectedIsAlpacaStock = $derived(
		selectedExpression
			? selectedExpression.instruments.some((id) => isAlpacaStock(id))
			: isAlpacaStock($market.selectedInstrument)
	);

	const SLEEP_HEARTBEAT_MS = 10_000;
	const SLEEP_JUMP_THRESHOLD_MS = 30_000;

	let resourcesDisposed = false;
	let stopRuntimeListeners: (() => void) | null = null;

	function disposeWorkspaceResources(): void {
		if (resourcesDisposed) return;
		resourcesDisposed = true;
		stopRuntimeListeners?.();
		stopRuntimeListeners = null;
		market.dispose();
		editing.dispose();
		preferencesManager.dispose();
		shutdown.dispose();
	}

	function createWorkspaceShutdownCoordinator() {
		return createShutdownCoordinator({
			deadlineMs: shutdownDeadlineMs,
			flushFrontendWrites: async () => {
				// Discard any unfinished drawing tool gesture without persisting incomplete drafts.
				editing.setActiveTool('pointer');
				const [drawingsOutcome, preferencesOk, trackedOutcome] = await Promise.all([
					editing.drainPendingWrites(),
					preferencesManager.flush(),
					writeTracker.drain()
				]);
				if (!drawingsOutcome.ok) {
					return { ok: false, error: drawingsOutcome.error };
				}
				if (!preferencesOk) {
					return {
						ok: false,
						error: $preferencesManager.saveError ?? 'Unable to save preferences before closing.'
					};
				}
				if (!trackedOutcome.ok) {
					return { ok: false, error: trackedOutcome.error };
				}
				return { ok: true, error: null };
			},
			prepareBackendShutdown: () => prepareShutdown(),
			finalizeClose: async () => {
				disposeWorkspaceResources();
				await windowCloseBridge.destroyWindow();
			},
			onCancelClose: () => {
				editing.clearDrainError();
				writeTracker.clearDrainError();
			}
		});
	}

	const shutdown = createWorkspaceShutdownCoordinator();

	onMount(() => {
		market.start();
		void market.refresh();
		void editing.loadInstrument($market.selectedInstrument);

		const handleOnline = () => {
			void market.requestRecovery('network_restore');
		};
		const handleResume = () => {
			void market.requestRecovery('resume');
		};
		window.addEventListener('online', handleOnline);
		document.addEventListener('resume', handleResume);

		let lastHeartbeatAt = Date.now();
		const sleepHeartbeat = setInterval(() => {
			const now = Date.now();
			const elapsed = now - lastHeartbeatAt;
			lastHeartbeatAt = now;
			if (elapsed >= SLEEP_HEARTBEAT_MS + SLEEP_JUMP_THRESHOLD_MS) {
				void market.requestRecovery('resume');
			}
		}, SLEEP_HEARTBEAT_MS);

		let unmounted = false;
		let unlistenClose: (() => void) | null = null;
		void windowCloseBridge
			.listenCloseRequested(() => {
				void shutdown.requestClose();
			})
			.then((unlisten) => {
				if (unmounted || resourcesDisposed) {
					unlisten();
				} else {
					unlistenClose = unlisten;
				}
			});

		stopRuntimeListeners = () => {
			unmounted = true;
			unlistenClose?.();
			unlistenClose = null;
			window.removeEventListener('online', handleOnline);
			document.removeEventListener('resume', handleResume);
			clearInterval(sleepHeartbeat);
		};

		return () => {
			disposeWorkspaceResources();
		};
	});

	function handleTimeframeSelect(timeframe: Timeframe): void {
		const instrument = $market.selectedInstrument;
		void market.select({ instrument, timeframe });
		preferencesManager.update((current) => ({ ...current, instrument, timeframe }));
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
		preferencesManager.update((current) => ({ ...current, instrument, timeframe }));
		if (instrumentChanged) {
			editing.setActiveTool('pointer');
			void editing.loadInstrument(instrument);
		}
	}

	function handleSelectExpression(expression: string): void {
		const timeframe = $market.selectedTimeframe;
		const selectionChanged = expression !== $market.selectedInstrument;
		void market.select({
			instrument: expression,
			timeframe
		});
		preferencesManager.update((current) => ({ ...current, instrument: expression, timeframe }));
		if (selectionChanged) {
			editing.setActiveTool('pointer');
			void editing.loadInstrument(expression);
		}
	}

	function handleTimezoneChange(mode: TimezoneMode): void {
		timezone = mode;
		preferencesManager.update((current) => ({ ...current, timezone: mode }));
	}

	function handleRsiPaneHeightChange(rsiPaneHeight: number): void {
		preferencesManager.update((current) => ({ ...current, rsiPaneHeight }));
	}

	function handlePriceScaleChange(priceScale: PriceScalePreferences): void {
		preferencesManager.update((current) => ({ ...current, priceScale }));
	}

	function openSettings(section: SettingsSection = 'canvas'): void {
		settingsInitialSection = section;
		settingsOpen = true;
	}

	function openProviderSettings(): void {
		if (onOpenProviderSettings) {
			onOpenProviderSettings();
		} else {
			openSettings('providers');
		}
	}

	function handleSwitchToDefaultKraken(): void {
		const timeframe = $market.selectedTimeframe;
		void market.select({ instrument: DEFAULT_INSTRUMENT, timeframe });
		preferencesManager.update((current) => ({
			...current,
			instrument: DEFAULT_INSTRUMENT,
			timeframe
		}));
		editing.setActiveTool('pointer');
		void editing.loadInstrument(DEFAULT_INSTRUMENT);
	}

	function handleProviderConfigurationApplied(): void {
		void market.ensureInstrumentsLoaded({ provider: 'alpaca', force: true });
		if (selectedIsAlpacaStock) {
			void market.reconnectProvider();
		}
	}

	function handleProviderCredentialsCleared(): void {
		void market.ensureInstrumentsLoaded({ provider: 'alpaca', force: true });
		if (selectedIsAlpacaStock) {
			market.disconnectProvider('Configure Alpaca to continue.', 'provider_unavailable', 'alpaca');
		}
	}
</script>

<div
	class="relative flex h-screen w-screen flex-col bg-[var(--ui-canvas,#131722)] text-[var(--ui-text,#d1d4dc)]"
	data-testid="desktop-chart-page"
	data-app-skin={$preferencesManager.preferences.appSkin.nightDrive ? 'night-drive' : undefined}
	data-selected-instrument={$market.selectedInstrument}
	data-selected-timeframe={$market.selectedTimeframe}
	data-loaded-instrument={$market.loadedInstrument}
	data-loaded-timeframe={$market.loadedTimeframe}
	data-candle-count={$market.candles.length}
	data-latest-close={$market.candles.at(-1)?.close ?? ''}
	data-latest-volume={$market.candles.at(-1)?.volume ?? ''}
	data-drawing-count={$editing.drawings.length}
	data-stale={$market.stale ? 'true' : 'false'}
>
	<header
		class="flex h-11 shrink-0 items-center justify-between border-b border-[var(--ui-divider,#2a2e39)] px-3 text-sm"
	>
		<div class="flex items-center gap-3">
			<InstrumentSwitcher
				bind:this={switcherRef}
				activeInstrument={$market.selectedInstrument}
				instruments={$market.instruments}
				loading={$market.loadingInstruments}
				stale={$market.instrumentsStale}
				catalogError={$market.instrumentsError}
				usStocksAvailable={$market.providers.alpaca?.available ??
					$market.instruments.some((i) => i.assetClass === 'us_equity')}
				usStocksUnavailableReason={$market.providers.alpaca?.reason}
				onSelect={handleSelectInstrument}
				onSelectExpression={handleSelectExpression}
				onOpen={() => market.ensureInstrumentsLoaded()}
				onConfigureAlpaca={openProviderSettings}
			/>
			<TimeframeSelector timeframe={$market.selectedTimeframe} onSelect={handleTimeframeSelect} />
			<IndicatorsMenu
				rsiEnabled={$settings.rsi.enabled}
				rsiLength={$settings.rsi.length}
				bollingerEnabled={$settings.bollinger.enabled}
				bollingerLength={$settings.bollinger.length}
				bollingerMultiplier={$settings.bollinger.multiplier}
				volumeUnavailable={selectedIsExpression}
				onToggleRsi={settings.toggleRsi}
				onToggleBollinger={settings.toggleBollinger}
			/>
			{#if $market.loadingTimeframe !== null}
				<span class="text-xs text-[var(--ui-muted,#787b86)]" data-testid="timeframe-loading"
					>Loading…</span
				>
			{:else if $market.loadingInstrument}
				<span class="text-xs text-[var(--ui-muted,#787b86)]" data-testid="loading-candles"
					>Loading…</span
				>
			{/if}
		</div>

		<div class="flex items-center gap-2 text-xs">
			<button
				type="button"
				data-testid="settings-btn"
				aria-label="Settings"
				title="Settings"
				aria-haspopup="dialog"
				aria-expanded={settingsOpen}
				onclick={() => {
					if (settingsOpen) {
						settingsOpen = false;
					} else {
						openSettings('canvas');
					}
				}}
				class="inline-flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:border-[var(--ui-accent,#2962ff)] focus-visible:outline-none {settingsOpen
					? 'border-[var(--ui-accent,#2962ff)] bg-[var(--ui-divider,#2a2e39)] text-white'
					: 'border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border,#363a45)] hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white'}"
			>
				<SettingsGearIcon />
			</button>
			<ConnectionStatusBadge
				status={$market.status}
				error={$market.error}
				constituents={loadedIsExpression ? $market.constituentStatuses : []}
			/>
			{#if $market.stale && $market.candles.length > 0}
				<button
					type="button"
					data-testid="market-stale-retry"
					onclick={() => void market.refresh()}
					class="inline-flex h-6 items-center rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-2 text-xs font-medium text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white focus-visible:border-[var(--ui-accent,#2962ff)] focus-visible:outline-none"
				>
					Retry
				</button>
			{/if}
		</div>
	</header>

	{#if $preferencesManager.loadWarning}
		<div
			role="status"
			data-testid="preferences-load-warning"
			data-suppress-chart-shortcuts="true"
			class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-3 py-2 text-xs text-[var(--ui-text,#d1d4dc)]"
		>
			<p class="min-w-0 flex-1">{$preferencesManager.loadWarning}</p>
			<div class="flex shrink-0 items-center gap-2">
				<button
					type="button"
					disabled={$preferencesManager.saving}
					onclick={() => void preferencesManager.retrySave()}
					class="rounded bg-[var(--ui-accent,#2962ff)] px-2.5 py-1 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:opacity-50"
				>
					Save current settings
				</button>
				<button
					type="button"
					onclick={() => preferencesManager.dismissLoadWarning()}
					class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)]"
				>
					Dismiss
				</button>
			</div>
		</div>
	{/if}

	{#if $preferencesManager.saveError}
		<div
			role="alert"
			data-testid="preferences-save-error"
			data-suppress-chart-shortcuts="true"
			class="flex shrink-0 items-center justify-between gap-3 border-b border-[#ef5350] bg-[var(--ui-surface,#1e222d)] px-3 py-2 text-xs text-[var(--ui-text,#d1d4dc)]"
		>
			<p class="min-w-0 flex-1 text-[#ef5350]">
				Could not save preferences: {$preferencesManager.saveError} Your current settings remain active
				in memory.
			</p>
			<button
				type="button"
				data-testid="preferences-save-retry"
				disabled={$preferencesManager.saving}
				onclick={() => void preferencesManager.retrySave()}
				class="shrink-0 rounded bg-[var(--ui-accent,#2962ff)] px-2.5 py-1 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:opacity-50"
			>
				{$preferencesManager.saving ? 'Retrying…' : 'Retry'}
			</button>
		</div>
	{/if}

	{#if $market.unavailable}
		<div
			role="status"
			data-testid="pair-unavailable"
			data-suppress-chart-shortcuts="true"
			class="flex shrink-0 flex-wrap items-center gap-3 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
		>
			{$market.selectedInstrument} is unavailable.
			<button
				type="button"
				class="underline hover:text-white"
				onclick={() => void switcherRef?.openMenu()}>Choose another Pair</button
			>
			{#if selectedHasOkx}
				<button type="button" class="underline hover:text-white" onclick={openProviderSettings}
					>Change OKX Region</button
				>
			{/if}
		</div>
	{/if}
	{#if selectedIsAlpacaStock && $market.errorCode === 'provider_unavailable' && $market.candles.length > 0}
		<div
			role="status"
			data-testid="alpaca-unconfigured-banner"
			data-suppress-chart-shortcuts="true"
			class="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-3 py-2 text-xs text-[var(--ui-text,#d1d4dc)]"
		>
			<p class="min-w-0 flex-1">
				Alpaca is not configured. Showing retained cached Candles and Drawings for
				{$market.selectedInstrument}.
			</p>
			<div class="flex shrink-0 items-center gap-2">
				<button
					type="button"
					data-testid="configure-alpaca-to-continue-btn"
					onclick={openProviderSettings}
					class="rounded bg-[var(--ui-accent,#2962ff)] px-2.5 py-1 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)]"
				>
					Configure Alpaca to continue
				</button>
				<button
					type="button"
					data-testid="switch-to-kraken-btn"
					onclick={handleSwitchToDefaultKraken}
					class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs font-medium text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white"
				>
					Switch to BTC/USD
				</button>
			</div>
		</div>
	{/if}

	{#if $preferencesManager.preferences.appSkin.nightDrive}<NightDriveEffects
			animate={$preferencesManager.preferences.appSkin.animateEffects}
		/>{/if}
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
				class="absolute top-3 left-1/2 z-60 flex -translate-x-1/2 items-center gap-3 rounded border border-[#ef5350] bg-[var(--ui-surface,#1e222d)] px-4 py-2 text-xs text-[var(--ui-text,#d1d4dc)] shadow-lg"
			>
				<span>Unable to load Drawings: {$editing.loadError}</span>
				<button
					type="button"
					data-testid="drawing-load-retry"
					class="rounded bg-[var(--ui-accent,#2962ff)] px-2.5 py-1 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)]"
					onclick={() => void editing.loadInstrument($market.selectedInstrument)}
				>
					Retry
				</button>
			</div>
		{/if}
		{#if $editing.creationError || $editing.updateError || $editing.deletionError}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				role="alert"
				data-testid={$editing.creationError
					? 'drawing-creation-error'
					: $editing.deletionError
						? 'drawing-deletion-error'
						: 'drawing-update-error'}
				data-suppress-chart-shortcuts="true"
				onpointerdown={(e) => e.stopPropagation()}
				onmousedown={(e) => e.stopPropagation()}
				onwheel={(e) => e.stopPropagation()}
				class="absolute bottom-4 left-1/2 z-60 -translate-x-1/2 rounded border border-[#ef5350] bg-[var(--ui-surface,#1e222d)] px-4 py-2 text-sm text-white"
			>
				{$editing.creationError ?? $editing.deletionError ?? $editing.updateError}
			</div>
		{/if}
		<DrawingToolbar
			lockAllDrawings={$preferencesManager.preferences.lockAllDrawings}
			onLockAllDrawingsChange={(lockAllDrawings: boolean) =>
				preferencesManager.update((current) => ({ ...current, lockAllDrawings }))}
			magnetMode={$preferencesManager.preferences.magnetMode}
			onMagnetModeChange={(magnetMode: MagnetMode) =>
				preferencesManager.update((current) => ({ ...current, magnetMode }))}
			activeTool={$editing.activeTool}
			onSelect={(tool: DrawingTool) => {
				editing.setActiveTool(tool);
			}}
		/>
		<div class="relative min-h-0 min-w-0 flex-1">
			{#if $market.loadingInstrument}
				<div
					class="flex h-full w-full items-center justify-center text-sm text-[var(--ui-muted,#787b86)]"
					role="status"
				>
					Loading {$market.selectedInstrument}…
				</div>
			{:else if $market.candles.length === 0 && $market.error}
				<div
					class="flex h-full w-full items-center justify-center p-6 text-center"
					data-testid="market-error-panel"
				>
					<div
						class="max-w-md rounded border border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-surface,#1e222d)] p-4"
					>
						<p class="font-medium text-white">
							Unable to load {$market.selectedInstrument} ({$market.selectedTimeframe})
						</p>
						<p class="mt-1 text-xs text-[var(--ui-muted,#787b86)]">{$market.error}</p>
						{#if $market.errorCode === 'provider_unavailable'}
							<p class="mt-2 text-xs text-[var(--ui-text,#d1d4dc)]">
								This instrument remains selected. Configure its data provider, retry once available,
								or switch to another instrument.
							</p>
						{/if}
						<div class="mt-3 flex flex-wrap items-center justify-center gap-2">
							{#if selectedIsAlpacaStock}
								<button
									type="button"
									data-testid="configure-alpaca-to-continue-btn"
									class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)]"
									onclick={openProviderSettings}
								>
									Configure Alpaca to continue
								</button>
								<button
									type="button"
									data-testid="switch-to-kraken-btn"
									class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-3 py-1.5 text-xs font-medium text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white"
									onclick={handleSwitchToDefaultKraken}
								>
									Switch to BTC/USD
								</button>
							{:else if $market.errorCode === 'provider_unavailable' && onOpenProviderSettings}
								<button
									type="button"
									class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--ui-accent-hover,#1e53e5)]"
									onclick={openProviderSettings}
								>
									Configure Provider
								</button>
							{/if}
							<button
								type="button"
								class="rounded px-3 py-1.5 text-xs font-medium {selectedIsAlpacaStock
									? 'border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white'
									: 'bg-[var(--ui-accent,#2962ff)] text-white hover:bg-[var(--ui-accent-hover,#1e53e5)]'}"
								onclick={() => void market.refresh()}
							>
								Retry
							</button>
							<button
								type="button"
								class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-3 py-1.5 text-xs font-medium text-[var(--ui-text,#d1d4dc)] hover:bg-[var(--ui-divider,#2a2e39)]"
								onclick={() => void switcherRef?.openMenu()}
							>
								Switch Instrument
							</button>
						</div>
					</div>
				</div>
			{:else}
				<CandlestickChart
					candles={$market.candles}
					chartAppearance={$chartAppearance}
					nightDrive={$preferencesManager.preferences.appSkin.nightDrive}
					indicatorSettings={settings}
					rsiPaneHeight={$preferencesManager.preferences.rsiPaneHeight}
					onRsiPaneHeightChange={handleRsiPaneHeightChange}
					magnetMode={$preferencesManager.preferences.magnetMode}
					priceScalePreferences={$preferencesManager.preferences.priceScale}
					onPriceScaleChange={handlePriceScaleChange}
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
					templateCollection={trackedDrawingTemplates}
				/>
			{/if}
		</div>
	</main>

	<footer
		class="flex h-8 shrink-0 items-center justify-between border-t border-[var(--ui-divider,#2a2e39)] px-3 text-xs"
		data-testid="chart-bottom-bar"
	>
		<div class="flex items-center gap-2">
			<TimezoneToggle value={timezone} persist={false} onchange={handleTimezoneChange} />
		</div>
	</footer>

	{#if settingsOpen}
		<SettingsModal
			appearance={$chartAppearance}
			appSkin={$preferencesManager.preferences.appSkin}
			onAppSkinChange={(appSkin: AppSkinPreferences) =>
				preferencesManager.update((current) => ({ ...current, appSkin }))}
			actions={chartAppearance}
			providerSettings={trackedProviderSettings}
			catalogError={$market.instrumentsError}
			initialSection={settingsInitialSection}
			onOkxRegionChanged={() => market.changeOkxRegion()}
			onProviderConfigurationApplied={handleProviderConfigurationApplied}
			onProviderCredentialsCleared={handleProviderCredentialsCleared}
			onReset={chartAppearance.reset}
			onClose={() => {
				settingsOpen = false;
			}}
		/>
	{/if}

	<CloseGuardDialog
		phase={$shutdown.phase}
		reason={$shutdown.reason}
		message={$shutdown.message}
		onRetry={() => void shutdown.retry()}
		onCancelClose={() => shutdown.cancelClose()}
		onQuitAnyway={() => void shutdown.quitAnyway()}
	/>
</div>
