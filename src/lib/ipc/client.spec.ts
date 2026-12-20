/* eslint-disable @typescript-eslint/prefer-promise-reject-errors -- Electron contextBridge rejects with serialized errors or transport strings. */
import { it, expect } from 'vitest';
import { createDesktopClient, DesktopIpcError, normalizeIpcError } from './client.ts';
import { IPC_ERROR_CODES } from './types.ts';
it.each(IPC_ERROR_CODES)('preserves %s across typed invocation errors', async (code) => {
	const client = createDesktopClient(() => Promise.reject({ code, message: 'Operation failed' }));
	await expect(client.loadPreferences()).rejects.toBeInstanceOf(DesktopIpcError);
	await expect(client.loadPreferences()).rejects.toMatchObject({
		code,
		message: 'Operation failed'
	});
});
it.each([new Error('Unexpected'), 'Unexpected'])(
	'normalizes transport failures',
	async (failure) => {
		const client = createDesktopClient(() => Promise.reject(failure));
		await expect(client.prepareShutdown()).rejects.toMatchObject({
			code: 'internal',
			message: 'Unexpected'
		});
	}
);
it('provides a fallback for unknown transport failures', () => {
	expect(normalizeIpcError(null)).toEqual({
		code: 'internal',
		message: 'Unexpected desktop IPC error.'
	});
});
