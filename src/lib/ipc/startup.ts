import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import {
	IPC_ERROR_CODES,
	type IpcError,
	type IpcErrorCode,
	type StartupState,
	type TauriInvoke
} from './types.ts';

const IPC_ERROR_CODE_SET = new Set<string>(IPC_ERROR_CODES);

export class DesktopIpcError extends Error implements IpcError {
	readonly code: IpcErrorCode;

	constructor(code: IpcErrorCode, message: string) {
		super(message);
		this.name = 'DesktopIpcError';
		this.code = code;
	}
}

export function isIpcError(value: unknown): value is IpcError {
	if (typeof value !== 'object' || value === null) return false;
	const candidate = value as Record<string, unknown>;
	return (
		typeof candidate.code === 'string' &&
		IPC_ERROR_CODE_SET.has(candidate.code) &&
		typeof candidate.message === 'string'
	);
}

export function normalizeIpcError(error: unknown): IpcError {
	if (isIpcError(error)) {
		return {
			code: error.code,
			message: error.message
		};
	}

	if (error instanceof Error && error.message.trim().length > 0) {
		return {
			code: 'internal',
			message: error.message
		};
	}

	if (typeof error === 'string' && error.trim().length > 0) {
		return {
			code: 'internal',
			message: error
		};
	}

	return {
		code: 'internal',
		message: 'Unexpected desktop IPC error.'
	};
}

function isStartupState(value: unknown): value is StartupState {
	if (typeof value !== 'object' || value === null) return false;
	const state = (value as Record<string, unknown>).state;
	return state === 'initializing' || state === 'ready';
}

async function invokeStartupCommand(
	command: 'get_startup_state' | 'retry_startup',
	invokeFn: TauriInvoke
): Promise<StartupState> {
	let raw: unknown;
	try {
		raw = await invokeFn<unknown>(command);
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}

	if (!isStartupState(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid startup state payload received from desktop backend.'
		);
	}

	return raw;
}

export async function getStartupState(invokeFn: TauriInvoke = tauriInvoke): Promise<StartupState> {
	return invokeStartupCommand('get_startup_state', invokeFn);
}

export async function retryStartup(invokeFn: TauriInvoke = tauriInvoke): Promise<StartupState> {
	return invokeStartupCommand('retry_startup', invokeFn);
}
