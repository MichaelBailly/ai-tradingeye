import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import {
	ALPACA_DATA_FEEDS,
	type AlpacaDataFeed,
	type ProviderConfiguration,
	type ProviderConfigurationInput,
	type TauriInvoke,
	type TestProviderConfigurationResult
} from './types.ts';

const ALPACA_FEED_SET = new Set<string>(ALPACA_DATA_FEEDS);

export interface ProviderSettingsClient {
	getConfiguration(): Promise<ProviderConfiguration>;
	testConfiguration(input: ProviderConfigurationInput): Promise<TestProviderConfigurationResult>;
	applyConfiguration(input: ProviderConfigurationInput): Promise<ProviderConfiguration>;
	clearCredentials(): Promise<ProviderConfiguration>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAlpacaDataFeed(value: unknown): value is AlpacaDataFeed {
	return typeof value === 'string' && ALPACA_FEED_SET.has(value);
}

function isProviderConfiguration(value: unknown): value is ProviderConfiguration {
	if (!isRecord(value)) return false;
	const { alpaca } = value;
	if (!isRecord(alpaca)) return false;
	return (
		typeof alpaca.configured === 'boolean' &&
		isAlpacaDataFeed(alpaca.feed) &&
		typeof alpaca.paper === 'boolean'
	);
}

function isTestProviderConfigurationResult(
	value: unknown
): value is TestProviderConfigurationResult {
	return isRecord(value) && value.valid === true;
}

export async function getProviderConfiguration(
	invokeFn: TauriInvoke = tauriInvoke
): Promise<ProviderConfiguration> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('get_provider_configuration');
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isProviderConfiguration(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider configuration payload received from desktop backend.'
		);
	}

	return raw;
}

export async function testProviderConfiguration(
	input: ProviderConfigurationInput,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<TestProviderConfigurationResult> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('test_provider_configuration', { input });
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isTestProviderConfigurationResult(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider test result payload received from desktop backend.'
		);
	}

	return raw;
}

export async function applyProviderConfiguration(
	input: ProviderConfigurationInput,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<ProviderConfiguration> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('apply_provider_configuration', { input });
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isProviderConfiguration(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider configuration payload received from desktop backend.'
		);
	}

	return raw;
}

export async function clearProviderCredentials(
	invokeFn: TauriInvoke = tauriInvoke
): Promise<ProviderConfiguration> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('clear_provider_credentials');
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isProviderConfiguration(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider configuration payload received from desktop backend.'
		);
	}

	return raw;
}

export function createIpcProviderSettings(
	invokeFn: TauriInvoke = tauriInvoke
): ProviderSettingsClient {
	return {
		getConfiguration: () => getProviderConfiguration(invokeFn),
		testConfiguration: (input) => testProviderConfiguration(input, invokeFn),
		applyConfiguration: (input) => applyProviderConfiguration(input, invokeFn),
		clearCredentials: () => clearProviderCredentials(invokeFn)
	};
}
