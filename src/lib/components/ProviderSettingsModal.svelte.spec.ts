import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderSettingsClient } from '#lib/ipc/providerSettings.ts';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import type { ProviderConfiguration } from '#lib/ipc/types.ts';
import ProviderSettingsModal from './ProviderSettingsModal.svelte';

function createMockClient(overrides: Partial<ProviderSettingsClient> = {}): ProviderSettingsClient {
	return {
		getConfiguration: vi.fn().mockResolvedValue({
			alpaca: { configured: false, feed: 'delayed_sip', paper: true }
		}),
		testConfiguration: vi.fn().mockResolvedValue({ valid: true }),
		applyConfiguration: vi.fn().mockResolvedValue({
			alpaca: { configured: true, feed: 'delayed_sip', paper: true }
		}),
		clearCredentials: vi.fn().mockResolvedValue({
			alpaca: { configured: false, feed: 'delayed_sip', paper: true }
		}),
		...overrides
	};
}

describe('ProviderSettingsModal', () => {
	it('defaults to delayed_sip and paper mode and explains unencrypted local SQLite storage', async () => {
		const client = createMockClient();
		await render(ProviderSettingsModal, {
			providerSettings: client,
			onClose: vi.fn()
		});

		await expect.element(page.getByTestId('provider-settings-modal')).toBeVisible();
		await expect
			.element(page.getByTestId('alpaca-configured-status'))
			.toHaveTextContent('Not configured');
		await expect
			.element(page.getByTestId('alpaca-mode-paper'))
			.toHaveAttribute('aria-pressed', 'true');
		await expect
			.element(page.getByTestId('alpaca-feed-delayed_sip'))
			.toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByTestId('alpaca-storage-notice')).toBeVisible();
		await expect.element(page.getByText('unencrypted locally in SQLite')).toBeVisible();
	});

	it('tests draft credentials without mutating saved state and surfaces auth/feed failures', async () => {
		const testMock = vi
			.fn()
			.mockResolvedValueOnce({ valid: true })
			.mockRejectedValueOnce(
				new DesktopIpcError(
					'provider_feed_access_denied',
					'Alpaca account does not have access to the sip data feed.'
				)
			);
		const applyMock = vi.fn();
		const client = createMockClient({ testConfiguration: testMock, applyConfiguration: applyMock });

		await render(ProviderSettingsModal, {
			providerSettings: client,
			onClose: vi.fn()
		});

		await page.getByTestId('alpaca-key-id-input').fill('PK_DRAFT_1');
		await page.getByTestId('alpaca-secret-key-input').fill('SK_DRAFT_1');
		await page.getByTestId('provider-test-btn').click();

		await expect
			.element(page.getByTestId('provider-settings-feedback'))
			.toHaveTextContent('Connection verified. Credentials and data feed access are valid.');
		await expect
			.element(page.getByTestId('alpaca-configured-status'))
			.toHaveTextContent('Not configured');
		expect(applyMock).not.toHaveBeenCalled();

		// Switch feed to SIP and test again -> failure
		await page.getByTestId('alpaca-feed-sip').click();
		await page.getByTestId('provider-test-btn').click();
		await expect
			.element(page.getByTestId('provider-settings-feedback'))
			.toHaveTextContent('Alpaca account does not have access to the sip data feed.');
	});

	it('saves and applies credentials, clears secret inputs, allows null-credential edits, and confirms clearing', async () => {
		const applyMock = vi
			.fn()
			.mockResolvedValueOnce({
				alpaca: { configured: true, feed: 'iex', paper: false }
			})
			.mockResolvedValueOnce({
				alpaca: { configured: true, feed: 'delayed_sip', paper: false }
			});
		const clearMock = vi.fn().mockResolvedValue({
			alpaca: { configured: false, feed: 'delayed_sip', paper: false }
		});
		const onApplied = vi.fn();
		const onCleared = vi.fn();

		const client = createMockClient({
			applyConfiguration: applyMock,
			clearCredentials: clearMock
		});

		await render(ProviderSettingsModal, {
			providerSettings: client,
			onConfigurationApplied: onApplied,
			onCredentialsCleared: onCleared,
			onClose: vi.fn()
		});

		await page.getByTestId('alpaca-key-id-input').fill('PK_SAVED');
		await page.getByTestId('alpaca-secret-key-input').fill('SK_SAVED');
		await page.getByTestId('alpaca-mode-live').click();
		await page.getByTestId('alpaca-feed-iex').click();
		await page.getByTestId('provider-save-btn').click();

		expect(applyMock).toHaveBeenCalledWith({
			credentials: { keyId: 'PK_SAVED', secretKey: 'SK_SAVED' },
			feed: 'iex',
			paper: false
		});
		await expect
			.element(page.getByTestId('alpaca-configured-status'))
			.toHaveTextContent('Configured');
		await expect.element(page.getByTestId('alpaca-key-id-input')).toHaveValue('');
		await expect.element(page.getByTestId('alpaca-secret-key-input')).toHaveValue('');
		expect(onApplied).toHaveBeenCalledTimes(1);

		// Change feed without re-entering credentials -> sends credentials: null
		await page.getByTestId('alpaca-feed-delayed_sip').click();
		await page.getByTestId('provider-save-btn').click();
		expect(applyMock).toHaveBeenLastCalledWith({
			credentials: null,
			feed: 'delayed_sip',
			paper: false
		});

		// Clear credentials requires confirmation
		await page.getByTestId('provider-clear-btn').click();
		await expect.element(page.getByTestId('provider-clear-confirm-panel')).toBeVisible();
		await page.getByTestId('provider-clear-cancel-btn').click();
		expect(clearMock).not.toHaveBeenCalled();

		await page.getByTestId('provider-clear-btn').click();
		await page.getByTestId('provider-clear-confirm-btn').click();
		expect(clearMock).toHaveBeenCalledTimes(1);
		expect(onCleared).toHaveBeenCalledTimes(1);
		await expect
			.element(page.getByTestId('alpaca-configured-status'))
			.toHaveTextContent('Not configured');
		// Feed and account mode retained after clear
		await expect
			.element(page.getByTestId('alpaca-feed-delayed_sip'))
			.toHaveAttribute('aria-pressed', 'true');
		await expect
			.element(page.getByTestId('alpaca-mode-live'))
			.toHaveAttribute('aria-pressed', 'true');
	});

	it('ignores obsolete async completions after draft edits', async () => {
		let resolveTest!: (value: { valid: true }) => void;
		const slowTest = vi.fn(
			() =>
				new Promise<{ valid: true }>((resolve) => {
					resolveTest = resolve;
				})
		);
		const client = createMockClient({
			testConfiguration: slowTest
		});

		const initialConfiguration: ProviderConfiguration = {
			alpaca: { configured: true, feed: 'delayed_sip', paper: true }
		};

		await render(ProviderSettingsModal, {
			providerSettings: client,
			initialConfiguration,
			onClose: vi.fn()
		});

		await page.getByTestId('provider-test-btn').click();
		// User edits feed before slow test resolves
		await page.getByTestId('alpaca-feed-iex').click();
		resolveTest({ valid: true });
		await Promise.resolve();

		await expect.element(page.getByTestId('provider-settings-feedback')).not.toBeInTheDocument();
	});

	it('notifies workspace when applyConfiguration commits even after a mid-flight draft edit', async () => {
		let resolveApply!: (value: ProviderConfiguration) => void;
		const slowApply = vi.fn(
			() =>
				new Promise<ProviderConfiguration>((resolve) => {
					resolveApply = resolve;
				})
		);
		const onApplied = vi.fn();
		const client = createMockClient({ applyConfiguration: slowApply });

		await render(ProviderSettingsModal, {
			providerSettings: client,
			initialConfiguration: {
				alpaca: { configured: true, feed: 'delayed_sip', paper: true }
			},
			onConfigurationApplied: onApplied,
			onClose: vi.fn()
		});

		await page.getByTestId('alpaca-feed-iex').click();
		await page.getByTestId('provider-save-btn').click();
		// User touches another control while apply is still in flight
		await page.getByTestId('alpaca-mode-live').click();

		resolveApply({ alpaca: { configured: true, feed: 'iex', paper: true } });
		await vi.waitFor(() => {
			expect(onApplied).toHaveBeenCalledWith({
				alpaca: { configured: true, feed: 'iex', paper: true }
			});
		});
	});

	it('reconciles uncertain apply failures via getConfiguration without hiding the error', async () => {
		const applyMock = vi
			.fn()
			.mockRejectedValueOnce(new DesktopIpcError('internal', 'IPC transport interrupted.'));
		const getMock = vi.fn().mockResolvedValue({
			alpaca: { configured: true, feed: 'iex' as const, paper: true }
		});
		const onApplied = vi.fn();
		const client = createMockClient({
			applyConfiguration: applyMock,
			getConfiguration: getMock
		});

		await render(ProviderSettingsModal, {
			providerSettings: client,
			initialConfiguration: {
				alpaca: { configured: true, feed: 'delayed_sip', paper: true }
			},
			onConfigurationApplied: onApplied,
			onClose: vi.fn()
		});

		await page.getByTestId('alpaca-feed-iex').click();
		await page.getByTestId('provider-save-btn').click();

		await expect
			.element(page.getByTestId('provider-settings-feedback'))
			.toHaveTextContent('IPC transport interrupted.');
		await vi.waitFor(() => {
			expect(getMock).toHaveBeenCalledTimes(1);
			expect(onApplied).toHaveBeenCalledWith({
				alpaca: { configured: true, feed: 'iex', paper: true }
			});
		});
	});
});
