<script lang="ts">
	import { onMount } from 'svelte';
	import { normalizeIpcError } from '#lib/ipc/client.ts';
	import DesktopChartWorkspace from '#lib/components/DesktopChartWorkspace.svelte';
	import type { DrawingPersistence } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createIpcDrawingPersistence } from '#lib/ipc/client.ts';
	import { createIpcDrawingTemplateCollection } from '#lib/ipc/client.ts';
	import { createIpcLiveClient } from '#lib/ipc/live.ts';
	import { createIpcMarketData } from '#lib/ipc/client.ts';
	import {
		loadPreferences as defaultLoadPreferences,
		savePreferences as defaultSavePreferences
	} from '#lib/ipc/client.ts';
	import { createIpcProviderSettings, type ProviderSettingsClient } from '#lib/ipc/client.ts';
	import { prepareShutdown as defaultPrepareShutdown } from '#lib/ipc/client.ts';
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

	let bootError = $state<import('#lib/ipc/types.ts').IpcError | null>(null);
	let active = false;
	async function boot() {
		bootError = null;
		try {
			const loaded = await preferencesManager.load();
			if (active) restoredPreferences = loaded;
		} catch (error) {
			if (active) bootError = normalizeIpcError(error);
		}
	}
	onMount(() => {
		active = true;
		void boot();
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
{:else if bootError}
	<div
		data-testid="desktop-boot-error"
		role="alert"
		class="flex h-screen flex-col items-center justify-center gap-4 bg-[#131722] text-[#d1d4dc]"
	>
		<p>Unable to open local storage</p>
		<p data-testid="desktop-boot-error-code">{bootError.code}</p>
		<p>{bootError.message}</p>
		<button class="rounded bg-[#2962ff] px-4 py-2" onclick={() => void boot()}>Retry</button>
	</div>
{:else}
	<div
		class="flex h-screen w-screen items-center justify-center bg-[#131722] text-sm text-[#787b86]"
		data-testid="desktop-preferences-loading"
		role="status"
	>
		Loading preferences…
	</div>
{/if}
