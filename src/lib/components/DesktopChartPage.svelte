<script lang="ts">
	import { onMount } from 'svelte';
	import { normalizeIpcError } from '#lib/ipc/client.ts';
	import DesktopChartWorkspace from '#lib/components/DesktopChartWorkspace.svelte';
	import type { DrawingPersistence } from '#lib/drawings/editing.ts';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import { createDesktopClient, type ProviderSettingsClient } from '#lib/ipc/client.ts';
	import { createIpcLiveClient } from '#lib/ipc/live.ts';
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

	const desktop = createDesktopClient();
	let {
		transport = desktop.market,
		drawingPersistence = desktop.drawings,
		drawingTemplates = desktop.drawingTemplates,
		providerSettings = desktop.providerSettings,
		createLiveClient = (callbacks) => createIpcLiveClient(callbacks),
		loadPreferences = desktop.loadPreferences,
		savePreferences = desktop.savePreferences,
		saveDebounceMs = DEFAULT_PREFERENCES_SAVE_DEBOUNCE_MS,
		prepareShutdown = desktop.prepareShutdown,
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
		class="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--ui-canvas,#131722)] text-[var(--ui-text,#d1d4dc)]"
	>
		<p>Unable to open local storage</p>
		<p data-testid="desktop-boot-error-code">{bootError.code}</p>
		<p>{bootError.message}</p>
		<button class="rounded bg-[var(--ui-accent,#2962ff)] px-4 py-2" onclick={() => void boot()}
			>Retry</button
		>
	</div>
{:else}
	<div
		class="flex h-screen w-screen items-center justify-center bg-[var(--ui-canvas,#131722)] text-sm text-[var(--ui-muted,#787b86)]"
		data-testid="desktop-preferences-loading"
		role="status"
	>
		Loading preferences…
	</div>
{/if}
