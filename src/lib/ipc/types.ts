export const IPC_ERROR_CODES = [
	'invalid_input',
	'not_found',
	'template_name_conflict',
	'template_revision_conflict',
	'provider_unavailable',
	'provider_failure',
	'provider_authentication_failed',
	'provider_feed_access_denied',
	'storage_failure',
	'subscription_superseded',
	'internal'
] as const;

export type IpcErrorCode = (typeof IPC_ERROR_CODES)[number];

export interface IpcError {
	code: IpcErrorCode;
	message: string;
}

export type StartupState = { state: 'initializing' } | { state: 'ready' };

export type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
