import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type { PrepareShutdownResult, ShutdownBlockReason, TauriInvoke } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isShutdownBlockReason(value: unknown): value is ShutdownBlockReason {
	return value === 'timeout' || value === 'write_failure';
}

function isPrepareShutdownResult(value: unknown): value is PrepareShutdownResult {
	if (!isRecord(value)) return false;
	if (value.state === 'ready') return true;
	return (
		value.state === 'blocked' &&
		isShutdownBlockReason(value.reason) &&
		typeof value.message === 'string'
	);
}

export async function prepareShutdown(
	invokeFn: TauriInvoke = tauriInvoke
): Promise<PrepareShutdownResult> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>('prepare_shutdown');
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isPrepareShutdownResult(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid shutdown preparation payload received from desktop backend.'
		);
	}

	return raw;
}
