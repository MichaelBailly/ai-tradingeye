import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { DesktopIpcError, invokeDesktopCommand, isRecord } from './invoke.ts';
import type { DesktopPreferences, LoadPreferencesResult, TauriInvoke } from './types.ts';

function isLoadPreferencesResult(value: unknown): value is LoadPreferencesResult {
	if (!isRecord(value)) return false;
	const { preferences, warning } = value;
	if (!isRecord(preferences)) return false;
	if (warning !== null && typeof warning !== 'string') return false;
	return typeof preferences.instrument === 'string' && typeof preferences.timeframe === 'string';
}

export async function loadPreferences(
	invokeFn: TauriInvoke = tauriInvoke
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
	invokeFn: TauriInvoke = tauriInvoke
): Promise<void> {
	await invokeDesktopCommand<null>('save_preferences', { preferences }, invokeFn);
}
