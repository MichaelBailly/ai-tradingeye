import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type { DesktopPreferences, LoadPreferencesResult, TauriInvoke } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('load_preferences');
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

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
	try {
		await invokeFn<null>('save_preferences', { preferences });
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}
}
