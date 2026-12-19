import { invoke as electronInvoke } from './bridge.ts';
import { DesktopIpcError, invokeDesktopCommand, isRecord } from './invoke.ts';
import {
	ALPACA_DATA_FEEDS,
	type AlpacaDataFeed,
	type ProviderConfiguration,
	type ProviderConfigurationInput,
	type DesktopInvoke,
	type TestProviderConfigurationResult
} from './types.ts';

const ALPACA_FEED_SET = new Set<string>(ALPACA_DATA_FEEDS);

export interface ProviderSettingsClient {
	getConfiguration(): Promise<ProviderConfiguration>;
	testConfiguration(input: ProviderConfigurationInput): Promise<TestProviderConfigurationResult>;
	applyConfiguration(input: ProviderConfigurationInput): Promise<ProviderConfiguration>;
	clearCredentials(): Promise<ProviderConfiguration>;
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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<ProviderConfiguration> {
	const raw = await invokeDesktopCommand<unknown>(
		'get_provider_configuration',
		undefined,
		invokeFn
	);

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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<TestProviderConfigurationResult> {
	const raw = await invokeDesktopCommand<unknown>(
		'test_provider_configuration',
		{ input },
		invokeFn
	);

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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<ProviderConfiguration> {
	const raw = await invokeDesktopCommand<unknown>(
		'apply_provider_configuration',
		{ input },
		invokeFn
	);

	if (!isProviderConfiguration(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider configuration payload received from desktop backend.'
		);
	}

	return raw;
}

export async function clearProviderCredentials(
	invokeFn: DesktopInvoke = electronInvoke
): Promise<ProviderConfiguration> {
	const raw = await invokeDesktopCommand<unknown>(
		'clear_provider_credentials',
		undefined,
		invokeFn
	);

	if (!isProviderConfiguration(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid provider configuration payload received from desktop backend.'
		);
	}

	return raw;
}

export function createIpcProviderSettings(
	invokeFn: DesktopInvoke = electronInvoke
): ProviderSettingsClient {
	return {
		getConfiguration: () => getProviderConfiguration(invokeFn),
		testConfiguration: (input) => testProviderConfiguration(input, invokeFn),
		applyConfiguration: (input) => applyProviderConfiguration(input, invokeFn),
		clearCredentials: () => clearProviderCredentials(invokeFn)
	};
}
