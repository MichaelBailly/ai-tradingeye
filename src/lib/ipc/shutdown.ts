import { invoke as electronInvoke } from './bridge.ts';
import { DesktopIpcError, invokeDesktopCommand, isRecord } from './invoke.ts';
import type { PrepareShutdownResult, ShutdownBlockReason, DesktopInvoke } from './types.ts';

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
	invokeFn: DesktopInvoke = electronInvoke
): Promise<PrepareShutdownResult> {
	const raw = await invokeDesktopCommand<unknown>('prepare_shutdown', undefined, invokeFn);

	if (!isPrepareShutdownResult(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid shutdown preparation payload received from desktop backend.'
		);
	}

	return raw;
}
