import { invoke as electronInvoke } from './bridge.ts';
import { IPC_ERROR_CODES, type IpcError, type IpcErrorCode, type DesktopInvoke } from './types.ts';

const IPC_ERROR_CODE_SET = new Set<string>(IPC_ERROR_CODES);

export class DesktopIpcError extends Error implements IpcError {
	readonly code: IpcErrorCode;

	constructor(code: IpcErrorCode, message: string) {
		super(message);
		this.name = 'DesktopIpcError';
		this.code = code;
	}
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isIpcError(value: unknown): value is IpcError {
	if (!isRecord(value)) return false;
	return (
		typeof value.code === 'string' &&
		IPC_ERROR_CODE_SET.has(value.code) &&
		typeof value.message === 'string'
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

function toDesktopIpcError(error: unknown): DesktopIpcError {
	const normalized = normalizeIpcError(error);
	return new DesktopIpcError(normalized.code, normalized.message);
}

export async function invokeDesktopCommand<T = unknown>(
	cmd: string,
	args?: Record<string, unknown>,
	invokeFn: DesktopInvoke = electronInvoke
): Promise<T> {
	try {
		return args === undefined ? await invokeFn<T>(cmd) : await invokeFn<T>(cmd, args);
	} catch (error) {
		throw toDesktopIpcError(error);
	}
}

export async function invokeValidatedDesktopCommand<T>(
	cmd: string,
	args: Record<string, unknown> | undefined,
	guard: (value: unknown) => value is T,
	invalidMessage: string,
	invokeFn: DesktopInvoke = electronInvoke
): Promise<T> {
	let raw: unknown;
	try {
		raw = args === undefined ? await invokeFn<unknown>(cmd) : await invokeFn<unknown>(cmd, args);
	} catch (error) {
		throw toDesktopIpcError(error);
	}

	if (!guard(raw)) {
		throw new DesktopIpcError('internal', invalidMessage);
	}

	return raw;
}
