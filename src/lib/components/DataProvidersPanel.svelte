<script lang="ts">
	import { onMount } from 'svelte';
	import type { ProviderSettingsClient } from '#lib/ipc/client.ts';
	import { normalizeIpcError } from '#lib/ipc/client.ts';
	import type {
		AlpacaDataFeed,
		ProviderConfiguration,
		ProviderConfigurationInput
	} from '#lib/ipc/types.ts';
	import SegmentedControl from './SegmentedControl.svelte';
	import SettingsField from './SettingsField.svelte';

	interface Props {
		onOkxRegionChanged?: () => void;
		providerSettings: ProviderSettingsClient;
		initialConfiguration?: ProviderConfiguration;
		onConfigurationApplied?: (config: ProviderConfiguration) => void;
		onCredentialsCleared?: (config: ProviderConfiguration) => void;
	}

	const REGIONS = [
		{ value: 'global', label: 'Global' },
		{ value: 'eea', label: 'Europe (EEA)' },
		{ value: 'us', label: 'US/Australia' }
	] as const;
	const DEFAULT_CONFIG: ProviderConfiguration = {
		okxRegion: 'global',
		alpaca: {
			configured: false,
			feed: 'delayed_sip',
			paper: true
		}
	};

	const ACCOUNT_MODE_OPTIONS = [
		{ value: 'paper' as const, label: 'Paper', testId: 'alpaca-mode-paper' },
		{ value: 'live' as const, label: 'Live', testId: 'alpaca-mode-live' }
	];

	const DATA_FEED_OPTIONS = [
		{ value: 'delayed_sip' as const, label: 'Delayed SIP', testId: 'alpaca-feed-delayed_sip' },
		{ value: 'sip' as const, label: 'SIP', testId: 'alpaca-feed-sip' },
		{ value: 'iex' as const, label: 'IEX', testId: 'alpaca-feed-iex' }
	];

	const DEFINITE_PRE_COMMIT_ERROR_CODES = new Set([
		'invalid_input',
		'provider_authentication_failed',
		'provider_feed_access_denied',
		'provider_failure',
		'storage_failure'
	]);

	let {
		providerSettings,
		onOkxRegionChanged,
		initialConfiguration = undefined,
		onConfigurationApplied = undefined,
		onCredentialsCleared = undefined
	}: Props = $props();

	let savedConfig = $state<ProviderConfiguration>(DEFAULT_CONFIG);
	let loading = $state(true);
	let loadError = $state<string | null>(null);

	let keyId = $state('');
	let secretKey = $state('');
	let feed = $state<AlpacaDataFeed>('delayed_sip');
	let paper = $state(true);

	let credentialsError = $state('');
	let feedback = $state<{ kind: 'success' | 'error'; message: string } | null>(null);
	let busyAction = $state<'test' | 'save' | 'clear' | null>(null);
	let confirmingClear = $state(false);

	let operationGeneration = 0;
	let disposed = false;

	let switchingRegion = $state(false);
	let regionError = $state('');
	async function changeRegion(region: ProviderConfiguration['okxRegion']) {
		if (isBusy || region === savedConfig.okxRegion) return;
		switchingRegion = true;
		regionError = '';
		try {
			const updated = await providerSettings.setOkxRegion(region);
			onOkxRegionChanged?.();
			if (!disposed) savedConfig = updated;
		} catch (error) {
			if (!disposed) regionError = normalizeIpcError(error).message;
		} finally {
			if (!disposed) switchingRegion = false;
		}
	}
	const isBusy = $derived(switchingRegion || loading || busyAction !== null);
	const accountMode = $derived<'paper' | 'live'>(paper ? 'paper' : 'live');

	function syncDraftFromSaved(config: ProviderConfiguration): void {
		savedConfig = config;
		feed = config.alpaca.feed;
		paper = config.alpaca.paper;
		keyId = '';
		secretKey = '';
		credentialsError = '';
	}

	async function loadCurrentConfiguration(): Promise<void> {
		const gen = ++operationGeneration;
		loading = true;
		loadError = null;
		try {
			const config = await providerSettings.getConfiguration();
			if (disposed || gen !== operationGeneration) return;
			syncDraftFromSaved(config);
		} catch (error) {
			if (disposed || gen !== operationGeneration) return;
			loadError = normalizeIpcError(error).message;
		} finally {
			if (!disposed && gen === operationGeneration) {
				loading = false;
			}
		}
	}

	onMount(() => {
		if (initialConfiguration) {
			syncDraftFromSaved(initialConfiguration);
			loading = false;
		} else {
			void loadCurrentConfiguration();
		}
		return () => {
			disposed = true;
			operationGeneration += 1;
		};
	});

	function buildValidatedInput(): ProviderConfigurationInput | null {
		const trimmedKey = keyId.trim();
		const trimmedSecret = secretKey.trim();

		if (trimmedKey.length > 0 !== trimmedSecret.length > 0) {
			credentialsError = 'Enter both Alpaca API Key ID and Secret Key.';
			return null;
		}

		if (trimmedKey.length === 0 && !savedConfig.alpaca.configured) {
			credentialsError = 'Alpaca API Key ID and Secret Key are required.';
			return null;
		}

		credentialsError = '';
		return {
			credentials: trimmedKey.length > 0 ? { keyId: trimmedKey, secretKey: trimmedSecret } : null,
			feed,
			paper
		};
	}

	async function handleTestConnection(): Promise<void> {
		const input = buildValidatedInput();
		if (!input) {
			feedback = null;
			return;
		}

		const gen = ++operationGeneration;
		busyAction = 'test';
		feedback = null;
		confirmingClear = false;
		try {
			await providerSettings.testConfiguration(input);
			if (disposed || gen !== operationGeneration) return;
			feedback = {
				kind: 'success',
				message: 'Connection verified. Credentials and data feed access are valid.'
			};
		} catch (error) {
			if (disposed || gen !== operationGeneration) return;
			feedback = {
				kind: 'error',
				message: normalizeIpcError(error).message
			};
		} finally {
			if (!disposed && gen === operationGeneration) {
				busyAction = null;
			}
		}
	}

	async function reconcileUncertainOutcome(previous: ProviderConfiguration): Promise<void> {
		try {
			const current = await providerSettings.getConfiguration();
			const changed =
				current.alpaca.configured !== previous.alpaca.configured ||
				current.alpaca.feed !== previous.alpaca.feed ||
				current.alpaca.paper !== previous.alpaca.paper;
			if (!disposed) {
				savedConfig = current;
			}
			if (changed) {
				if (current.alpaca.configured) {
					onConfigurationApplied?.(current);
				} else {
					onCredentialsCleared?.(current);
				}
			}
		} catch {
			// Best-effort reconciliation; original error feedback remains visible.
		}
	}

	async function handleUncertainWriteError(
		error: unknown,
		gen: number,
		previous: ProviderConfiguration
	): Promise<void> {
		const normalized = normalizeIpcError(error);
		if (!disposed && gen === operationGeneration) {
			feedback = {
				kind: 'error',
				message: normalized.message
			};
		}
		if (!DEFINITE_PRE_COMMIT_ERROR_CODES.has(normalized.code)) {
			await reconcileUncertainOutcome(previous);
		}
	}

	async function handleSaveAndApply(): Promise<void> {
		const input = buildValidatedInput();
		if (!input) {
			feedback = null;
			return;
		}

		const previous = savedConfig;
		const gen = ++operationGeneration;
		busyAction = 'save';
		feedback = null;
		confirmingClear = false;
		try {
			const updated = await providerSettings.applyConfiguration(input);
			onConfigurationApplied?.(updated);
			if (disposed || gen !== operationGeneration) return;
			syncDraftFromSaved(updated);
			feedback = {
				kind: 'success',
				message: 'Alpaca settings saved and applied.'
			};
		} catch (error) {
			await handleUncertainWriteError(error, gen, previous);
		} finally {
			if (!disposed && gen === operationGeneration) {
				busyAction = null;
			}
		}
	}

	async function handleConfirmClear(): Promise<void> {
		const previous = savedConfig;
		const gen = ++operationGeneration;
		busyAction = 'clear';
		feedback = null;
		try {
			const cleared = await providerSettings.clearCredentials();
			onCredentialsCleared?.(cleared);
			if (disposed || gen !== operationGeneration) return;
			syncDraftFromSaved(cleared);
			confirmingClear = false;
			feedback = {
				kind: 'success',
				message:
					'Alpaca credentials cleared. Feed settings, cached Candles, and Drawings were retained.'
			};
		} catch (error) {
			await handleUncertainWriteError(error, gen, previous);
		} finally {
			if (!disposed && gen === operationGeneration) {
				busyAction = null;
			}
		}
	}

	function handleDraftChange(): void {
		operationGeneration += 1;
		busyAction = null;
		credentialsError = '';
		feedback = null;
	}
</script>

<div class="space-y-4">
	<section
		class="flex items-center justify-between gap-3 rounded border border-[var(--ui-divider,#2a2e39)] bg-[var(--ui-canvas,#131722)] px-3 py-2"
		aria-label="Kraken Data Provider"
		data-testid="kraken-provider-row"
	>
		<span class="text-xs font-medium text-white">Kraken</span>
		<span class="text-[11px] text-[var(--ui-muted,#787b86)]">
			Built-in — no configuration required
		</span>
	</section>
	<fieldset
		class="space-y-2"
		data-testid="okx-provider-row"
		disabled={isBusy || Boolean(loadError)}
	>
		<legend class="text-xs font-semibold text-white">OKX Region</legend>
		<SegmentedControl
			label="OKX Region"
			options={REGIONS}
			value={savedConfig.okxRegion}
			onChange={(region: ProviderConfiguration['okxRegion']) => void changeRegion(region)}
		/>
		<p class="text-[11px] text-[var(--ui-muted,#787b86)]">
			Built-in — no credentials required. Changes apply immediately.
		</p>
		{#if regionError}<p class="text-xs text-[#ef5350]" role="alert">{regionError}</p>{/if}
	</fieldset>

	<section class="space-y-4 border-t border-[var(--ui-divider,#2a2e39)] pt-4" aria-label="Alpaca">
		<div class="flex items-center justify-between gap-2">
			<h3 class="text-xs font-semibold text-white">Alpaca</h3>
			{#if !loading && !loadError}
				<span
					class="text-xs font-medium {savedConfig.alpaca.configured
						? 'text-[#26a69a]'
						: 'text-[var(--ui-muted,#787b86)]'}"
					data-testid="alpaca-configured-status"
				>
					{savedConfig.alpaca.configured ? 'Configured' : 'Not configured'}
				</span>
			{/if}
		</div>

		{#if loading}
			<p
				class="text-xs text-[var(--ui-muted,#787b86)]"
				role="status"
				data-testid="provider-settings-loading"
			>
				Loading provider settings…
			</p>
		{:else if loadError}
			<div
				class="space-y-2 rounded border border-[#ef5350]/50 bg-[var(--ui-canvas,#131722)] p-3"
				role="alert"
				data-testid="provider-settings-load-error"
			>
				<p class="text-xs text-[#ef5350]">{loadError}</p>
				<button
					type="button"
					onclick={() => void loadCurrentConfiguration()}
					class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-2.5 py-1 text-xs font-medium text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white"
				>
					Retry
				</button>
			</div>
		{:else}
			<div
				class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)]/80 px-3 py-2 text-[11px] leading-relaxed text-[var(--ui-muted,#787b86)]"
				data-testid="alpaca-storage-notice"
			>
				Alpaca API credentials are stored <strong class="font-medium text-[var(--ui-text,#d1d4dc)]">
					unencrypted locally in SQLite
				</strong> on this device (no OS keyring or Stronghold). Saved keys are never sent back to the
				UI or written to logs.
			</div>

			<div class="space-y-3">
				<SettingsField
					id="alpaca-key-id"
					testId="alpaca-key-id-input"
					label="API Key ID"
					value={keyId}
					autocomplete="off"
					placeholder={savedConfig.alpaca.configured
						? 'Saved — enter new Key ID to replace'
						: 'PK...'}
					hint={savedConfig.alpaca.configured
						? 'Leave both credential fields blank to keep saved keys while changing feed or account mode.'
						: 'Enter your Alpaca API Key ID.'}
					invalid={Boolean(credentialsError)}
					oninput={(event: Event) => {
						keyId = (event.currentTarget as HTMLInputElement).value;
						handleDraftChange();
					}}
				/>

				<SettingsField
					id="alpaca-secret-key"
					testId="alpaca-secret-key-input"
					label="API Secret Key"
					type="password"
					value={secretKey}
					autocomplete="off"
					placeholder={savedConfig.alpaca.configured
						? 'Saved — enter new Secret Key to replace'
						: 'Enter secret key'}
					error={credentialsError}
					hint="Never displayed again after saving."
					oninput={(event: Event) => {
						secretKey = (event.currentTarget as HTMLInputElement).value;
						handleDraftChange();
					}}
				/>

				<div class="space-y-1.5">
					<span class="block text-xs text-[var(--ui-text,#d1d4dc)]">Account mode</span>
					<SegmentedControl
						label="Alpaca account mode"
						options={ACCOUNT_MODE_OPTIONS}
						value={accountMode}
						onChange={(mode: 'paper' | 'live') => {
							paper = mode === 'paper';
							handleDraftChange();
						}}
					/>
				</div>

				<div class="space-y-1.5">
					<span class="block text-xs text-[var(--ui-text,#d1d4dc)]">Data feed</span>
					<SegmentedControl
						label="Alpaca data feed"
						options={DATA_FEED_OPTIONS}
						value={feed}
						onChange={(nextFeed: AlpacaDataFeed) => {
							feed = nextFeed;
							handleDraftChange();
						}}
					/>
					<p class="text-[11px] text-[var(--ui-muted,#787b86)]">
						Default is Delayed SIP (15-minute delayed) with Paper mode. Changing feed clears cached
						Alpaca Candles while keeping Drawings and crypto data.
					</p>
				</div>
			</div>

			{#if feedback}
				<div
					role={feedback.kind === 'error' ? 'alert' : 'status'}
					data-testid="provider-settings-feedback"
					data-feedback-kind={feedback.kind}
					class="rounded border px-3 py-2 text-xs {feedback.kind === 'error'
						? 'border-[#ef5350]/60 bg-[#ef5350]/10 text-[#ef5350]'
						: 'border-[#26a69a]/60 bg-[#26a69a]/10 text-[#26a69a]'}"
				>
					{feedback.message}
				</div>
			{/if}

			<div class="flex flex-wrap items-center gap-2 pt-1">
				<button
					type="button"
					data-testid="provider-test-btn"
					disabled={isBusy}
					onclick={() => void handleTestConnection()}
					class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-3 py-1.5 text-xs font-medium text-[var(--ui-text,#d1d4dc)] transition-colors hover:border-[var(--ui-border-hover,#4b5162)] hover:bg-[var(--ui-divider,#2a2e39)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
				>
					{busyAction === 'test' ? 'Testing…' : 'Test connection'}
				</button>
				<button
					type="button"
					data-testid="provider-save-btn"
					disabled={isBusy}
					onclick={() => void handleSaveAndApply()}
					class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:cursor-not-allowed disabled:opacity-50"
				>
					{busyAction === 'save' ? 'Saving…' : 'Save and apply'}
				</button>
			</div>

			{#if savedConfig.alpaca.configured}
				<div class="border-t border-[var(--ui-divider,#2a2e39)] pt-3">
					{#if confirmingClear}
						<div
							class="space-y-2 rounded border border-[#ef5350]/50 bg-[var(--ui-canvas,#131722)] p-3"
							data-testid="provider-clear-confirm-panel"
						>
							<p class="text-xs text-[var(--ui-text,#d1d4dc)]">
								Clear saved Alpaca credentials? Feed and account settings, cached Candles, and
								Drawings will be retained.
							</p>
							<div class="flex items-center gap-2">
								<button
									type="button"
									data-testid="provider-clear-confirm-btn"
									disabled={isBusy}
									onclick={() => void handleConfirmClear()}
									class="rounded bg-[#ef5350] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#d32f2f] disabled:opacity-50"
								>
									{busyAction === 'clear' ? 'Clearing…' : 'Confirm clear'}
								</button>
								<button
									type="button"
									data-testid="provider-clear-cancel-btn"
									disabled={isBusy}
									onclick={() => {
										confirmingClear = false;
									}}
									class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-surface,#1e222d)] px-2.5 py-1 text-xs font-medium text-[var(--ui-text,#d1d4dc)] hover:border-[var(--ui-border-hover,#4b5162)] hover:text-white"
								>
									Cancel
								</button>
							</div>
						</div>
					{:else}
						<button
							type="button"
							data-testid="provider-clear-btn"
							disabled={isBusy}
							onclick={() => {
								confirmingClear = true;
								feedback = null;
							}}
							class="rounded border border-[#ef5350]/50 bg-[var(--ui-canvas,#131722)] px-2.5 py-1 text-xs font-medium text-[#ef5350] transition-colors hover:border-[#ef5350] hover:bg-[#ef5350]/10 disabled:opacity-50"
						>
							Clear credentials
						</button>
					{/if}
				</div>
			{/if}
		{/if}
	</section>
</div>
