import { invoke as electronInvoke } from './bridge.ts';
import {
	DesktopIpcError,
	invokeDesktopCommand,
	isIpcError,
	isRecord,
	normalizeIpcError
} from './invoke.ts';
import type { StartupState, DesktopInvoke } from './types.ts';

export { DesktopIpcError, isIpcError, normalizeIpcError };

function isStartupState(value: unknown): value is StartupState {
	if (!isRecord(value)) return false;
	return value.state === 'initializing' || value.state === 'ready';
}

async function invokeStartupCommand(
	command: 'get_startup_state' | 'retry_startup',
	invokeFn: DesktopInvoke
): Promise<StartupState> {
	const raw = await invokeDesktopCommand<unknown>(command, undefined, invokeFn);

	if (!isStartupState(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid startup state payload received from desktop backend.'
		);
	}

	return raw;
}

export async function getStartupState(
	invokeFn: DesktopInvoke = electronInvoke
): Promise<StartupState> {
	return invokeStartupCommand('get_startup_state', invokeFn);
}

export async function retryStartup(
	invokeFn: DesktopInvoke = electronInvoke
): Promise<StartupState> {
	return invokeStartupCommand('retry_startup', invokeFn);
}
