import { describe, expect, it, vi } from 'vitest';
import {
	applyProviderConfiguration,
	clearProviderCredentials,
	createIpcProviderSettings,
	getProviderConfiguration,
	testProviderConfiguration
} from './providerSettings.ts';
import { DesktopIpcError } from './startup.ts';

describe('providerSettings IPC adapter', () => {
	it('gets, tests, applies, and clears provider configuration via named IPC commands', async () => {
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'get_provider_configuration') {
				return Promise.resolve({
					alpaca: { configured: false, feed: 'delayed_sip', paper: true }
				});
			}
			if (cmd === 'test_provider_configuration') {
				return Promise.resolve({ valid: true });
			}
			if (cmd === 'apply_provider_configuration') {
				return Promise.resolve({
					alpaca: { configured: true, feed: 'sip', paper: false }
				});
			}
			if (cmd === 'clear_provider_credentials') {
				return Promise.resolve({
					alpaca: { configured: false, feed: 'sip', paper: false }
				});
			}
			return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
		});

		const client = createIpcProviderSettings(invoke as never);

		const initial = await client.getConfiguration();
		expect(initial).toEqual({ alpaca: { configured: false, feed: 'delayed_sip', paper: true } });

		const draftInput = {
			credentials: { keyId: 'PK123', secretKey: 'SK456' },
			feed: 'sip' as const,
			paper: false
		};
		expect(await client.testConfiguration(draftInput)).toEqual({ valid: true });
		expect(invoke).toHaveBeenCalledWith('test_provider_configuration', { input: draftInput });

		const applied = await client.applyConfiguration(draftInput);
		expect(applied).toEqual({ alpaca: { configured: true, feed: 'sip', paper: false } });
		expect(invoke).toHaveBeenCalledWith('apply_provider_configuration', { input: draftInput });

		const cleared = await client.clearCredentials();
		expect(cleared).toEqual({ alpaca: { configured: false, feed: 'sip', paper: false } });
		expect(invoke).toHaveBeenCalledWith('clear_provider_credentials');
	});

	it('normalizes structured auth/feed/storage IPC errors into DesktopIpcError', async () => {
		const authInvoke = vi.fn().mockRejectedValue({
			code: 'provider_authentication_failed',
			message: 'Alpaca authentication failed.'
		});
		await expect(
			testProviderConfiguration(
				{
					credentials: { keyId: 'PK_BAD', secretKey: 'SK_BAD' },
					feed: 'delayed_sip',
					paper: true
				},
				authInvoke as never
			)
		).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'provider_authentication_failed',
			message: 'Alpaca authentication failed.'
		});

		const feedInvoke = vi.fn().mockRejectedValue({
			code: 'provider_feed_access_denied',
			message: 'Feed access denied.'
		});
		await expect(
			applyProviderConfiguration(
				{ credentials: null, feed: 'sip', paper: true },
				feedInvoke as never
			)
		).rejects.toBeInstanceOf(DesktopIpcError);
	});

	it('rejects malformed payloads with internal DesktopIpcError', async () => {
		const badConfig = vi.fn().mockResolvedValue({ alpaca: { configured: 'yes', feed: 'bad' } });
		await expect(getProviderConfiguration(badConfig as never)).rejects.toMatchObject({
			code: 'internal'
		});

		const badTest = vi.fn().mockResolvedValue({ valid: false });
		await expect(
			testProviderConfiguration(
				{ credentials: null, feed: 'delayed_sip', paper: true },
				badTest as never
			)
		).rejects.toMatchObject({
			code: 'internal'
		});

		const badClear = vi.fn().mockResolvedValue(null);
		await expect(clearProviderCredentials(badClear as never)).rejects.toMatchObject({
			code: 'internal'
		});
	});
});
