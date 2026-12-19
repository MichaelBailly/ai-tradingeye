<script lang="ts">
	import { onMount } from 'svelte';
	import DesktopChartWorkspace from '#lib/components/DesktopChartWorkspace.svelte';
	import type { DrawingPersistence } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createIpcDrawingPersistence } from '#lib/ipc/drawings.ts';
	import { createIpcDrawingTemplateCollection } from '#lib/ipc/drawingTemplates.ts';
	import { createIpcLiveClient } from '#lib/ipc/live.ts';
	import { createIpcMarketData } from '#lib/ipc/market.ts';
	import {
		loadPreferences as defaultLoadPreferences,
		savePreferences as defaultSavePreferences
	} from '#lib/ipc/preferences.ts';
	import {
		createIpcProviderSettings,
		type ProviderSettingsClient
	} from '#lib/ipc/providerSettings.ts';
	import { prepareShutdown as defaultPrepareShutdown } from '#lib/ipc/shutdown.ts';
	import type {
		DesktopPreferences,
		LoadPreferencesResult,
		PrepareShutdownResult
	} from '#lib/ipc/types.ts';
	import { DEFAULT_SHUTDOWN_DEADLINE_MS } from '#lib/lifecycle/shutdown.ts';
	import {
		createDesktopWindowCloseBridge,
		type WindowCloseBridge
	} from '#lib/lifecycle/windowClose.ts';
	import type { MarketDataAdapters, MarketDataTransport } from '#lib/market/session.ts';
	import {
		createDesktopPreferencesManager,
		DEFAULT_PREFERENCES_SAVE_DEBOUNCE_MS
	} from '#lib/preferences/desktop.ts';

	interface Props {
		transport?: MarketDataTransport;
		drawingPersistence?: DrawingPersistence;
		drawingTemplates?: DrawingTemplateCollection;
		providerSettings?: ProviderSettingsClient;
		createLiveClient?: MarketDataAdapters['createLiveClient'];
		loadPreferences?: () => Promise<LoadPreferencesResult>;
		savePreferences?: (preferences: DesktopPreferences) => Promise<void>;
		saveDebounceMs?: number;
		prepareShutdown?: () => Promise<PrepareShutdownResult>;
		windowCloseBridge?: WindowCloseBridge;
		shutdownDeadlineMs?: number;
		onOpenProviderSettings?: () => void;
	}

	let {
		transport = createIpcMarketData(),
		drawingPersistence = createIpcDrawingPersistence(),
		drawingTemplates = createIpcDrawingTemplateCollection(),
		providerSettings = createIpcProviderSettings(),
		createLiveClient = (callbacks) => createIpcLiveClient(callbacks),
		loadPreferences = defaultLoadPreferences,
		savePreferences = defaultSavePreferences,
		saveDebounceMs = DEFAULT_PREFERENCES_SAVE_DEBOUNCE_MS,
		prepareShutdown = defaultPrepareShutdown,
		windowCloseBridge = createDesktopWindowCloseBridge(),
		shutdownDeadlineMs = DEFAULT_SHUTDOWN_DEADLINE_MS,
		onOpenProviderSettings = undefined
	}: Props = $props();

	function createManager() {
		return createDesktopPreferencesManager({
			load: loadPreferences,
			save: savePreferences,
			debounceMs: saveDebounceMs
		});
	}

	const preferencesManager = createManager();
	let restoredPreferences = $state.raw<DesktopPreferences | null>(null);

	onMount(() => {
		let active = true;
		void preferencesManager.load().then((loaded) => {
			if (active) {
				restoredPreferences = loaded;
			}
		});
		return () => {
			active = false;
			preferencesManager.dispose();
		};
	});
</script>

{#if restoredPreferences}
	<DesktopChartWorkspace
		initialPreferences={restoredPreferences}
		{preferencesManager}
		{transport}
		{drawingPersistence}
		{drawingTemplates}
		{providerSettings}
		{createLiveClient}
		{prepareShutdown}
		{windowCloseBridge}
		{shutdownDeadlineMs}
		{onOpenProviderSettings}
	/>
{:else}
	<div
		class="flex h-screen w-screen items-center justify-center bg-[#131722] text-sm text-[#787b86]"
		data-testid="desktop-preferences-loading"
		role="status"
	>
		Loading preferences…
	</div>
{/if}
