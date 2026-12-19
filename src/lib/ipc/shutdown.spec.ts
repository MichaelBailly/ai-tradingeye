import { describe, expect, it, vi } from 'vitest';
import { prepareShutdown } from './shutdown.ts';
import { DesktopIpcError } from './startup.ts';

describe('prepareShutdown IPC adapter', () => {
	it('returns ready when Electron reports shutdown preparation is ready', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'ready' });
		const result = await prepareShutdown(invoke);

		expect(invoke).toHaveBeenCalledWith('prepare_shutdown');
		expect(result).toEqual({ state: 'ready' });
	});

	it('returns blocked with timeout or write_failure reason and message', async () => {
		const invoke = vi
			.fn()
			.mockResolvedValueOnce({
				state: 'blocked',
				reason: 'timeout',
				message: 'Pending writes did not finish within 5s.'
			})
			.mockResolvedValueOnce({
				state: 'blocked',
				reason: 'write_failure',
				message: 'Disk write failed.'
			});

		expect(await prepareShutdown(invoke)).toEqual({
			state: 'blocked',
			reason: 'timeout',
			message: 'Pending writes did not finish within 5s.'
		});
		expect(await prepareShutdown(invoke)).toEqual({
			state: 'blocked',
			reason: 'write_failure',
			message: 'Disk write failed.'
		});
	});

	it('rejects malformed payloads with internal DesktopIpcError', async () => {
		const invoke = vi.fn().mockResolvedValue({ state: 'blocked', reason: 'unknown' });

		await expect(prepareShutdown(invoke)).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'internal'
		});
	});

	it('normalizes rejected IPC errors into DesktopIpcError', async () => {
		const invoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'SQLite worker unavailable.'
		});

		await expect(prepareShutdown(invoke)).rejects.toBeInstanceOf(DesktopIpcError);
		await expect(prepareShutdown(invoke)).rejects.toMatchObject({
			code: 'storage_failure',
			message: 'SQLite worker unavailable.'
		});
	});
});
