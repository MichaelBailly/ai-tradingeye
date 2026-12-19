import { invoke as electronInvoke } from './bridge.ts';
import { DesktopIpcError, invokeDesktopCommand, isRecord } from './invoke.ts';
import type { DesktopPreferences, LoadPreferencesResult, DesktopInvoke } from './types.ts';

function isLoadPreferencesResult(value: unknown): value is LoadPreferencesResult {
	if (!isRecord(value)) return false;
	const { preferences, warning } = value;
	if (!isRecord(preferences)) return false;
	if (warning !== null && typeof warning !== 'string') return false;
	return typeof preferences.instrument === 'string' && typeof preferences.timeframe === 'string';
}

export async function loadPreferences(
	invokeFn: DesktopInvoke = electronInvoke
): Promise<LoadPreferencesResult> {
	const raw = await invokeDesktopCommand<unknown>('load_preferences', undefined, invokeFn);

	if (!isLoadPreferencesResult(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid preferences payload received from desktop backend.'
		);
	}

	return raw;
}

export async function savePreferences(
	preferences: DesktopPreferences,
	invokeFn: DesktopInvoke = electronInvoke
): Promise<void> {
	await invokeDesktopCommand<null>('save_preferences', { preferences }, invokeFn);
}
