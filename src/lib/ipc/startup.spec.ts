import { describe, expect, it, vi } from 'vitest';
import { getStartupState, isIpcError, normalizeIpcError, retryStartup } from './startup.ts';

describe('getStartupState', () => {
	it('returns ready state from typed get_startup_state invoke', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'ready' });

		const result = await getStartupState(invoke);

		expect(invoke).toHaveBeenCalledWith('get_startup_state');
		expect(result).toEqual({ state: 'ready' });
	});

	it('returns initializing state from typed get_startup_state invoke', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'initializing' });

		const result = await getStartupState(invoke);

		expect(result).toEqual({ state: 'initializing' });
	});

	it('preserves structured IpcError rejections such as storage_failure', async () => {
		const invoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'Database schema is newer than this version of ai-tradingeye.'
		});

		await expect(getStartupState(invoke)).rejects.toMatchObject({
			code: 'storage_failure',
			message: 'Database schema is newer than this version of ai-tradingeye.'
		});
	});

	it('rejects malformed startup payloads with an internal transport error', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'unknown_state' });

		await expect(getStartupState(invoke)).rejects.toMatchObject({
			code: 'internal',
			message: 'Invalid startup state payload received from desktop backend.'
		});
	});

	it('normalizes unexpected bridge errors into internal IpcError without losing readability', () => {
		const normalized = normalizeIpcError(new Error('IPC bridge unavailable'));
		expect(isIpcError(normalized)).toBe(true);
		expect(normalized).toEqual({
			code: 'internal',
			message: 'IPC bridge unavailable'
		});
	});
});

describe('retryStartup', () => {
	it('invokes retry_startup and returns the transitioned StartupState', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'initializing' });

		const result = await retryStartup(invoke);

		expect(invoke).toHaveBeenCalledWith('retry_startup');
		expect(result).toEqual({ state: 'initializing' });
	});

	it('preserves structured storage_failure errors from retry_startup', async () => {
		const invoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'Local storage directories could not be resolved.'
		});

		await expect(retryStartup(invoke)).rejects.toMatchObject({
			code: 'storage_failure',
			message: 'Local storage directories could not be resolved.'
		});
	});
});
