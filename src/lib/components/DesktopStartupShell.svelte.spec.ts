import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import type { StartupState } from '#lib/ipc/types.ts';
import DesktopStartupShell from './DesktopStartupShell.svelte';

describe('DesktopStartupShell', () => {
	it('displays initializing and transitions to ready after get_startup_state resolves', async () => {
		let resolveState!: (value: StartupState) => void;
		const loadStartupState = vi.fn(
			() =>
				new Promise<StartupState>((resolve) => {
					resolveState = resolve;
				})
		);

		await render(DesktopStartupShell, { loadStartupState });

		await expect
			.element(page.getByTestId('desktop-startup-status'))
			.toHaveTextContent('Initializing desktop runtime…');

		resolveState({ state: 'ready' });

		await expect
			.element(page.getByTestId('desktop-startup-status'))
			.toHaveTextContent('Desktop runtime ready');
		expect(loadStartupState).toHaveBeenCalledTimes(1);
	});

	it('shows a recoverable storage_failure message and retries on demand', async () => {
		const loadStartupState = vi
			.fn<() => Promise<StartupState>>()
			.mockRejectedValueOnce({
				code: 'storage_failure',
				message: 'Local storage could not be initialized.'
			})
			.mockResolvedValueOnce({ state: 'ready' });

		await render(DesktopStartupShell, { loadStartupState });

		await expect
			.element(page.getByTestId('desktop-startup-error'))
			.toHaveTextContent('Local storage could not be initialized.');

		await page.getByRole('button', { name: 'Retry' }).click();

		await expect
			.element(page.getByTestId('desktop-startup-status'))
			.toHaveTextContent('Desktop runtime ready');
		expect(loadStartupState).toHaveBeenCalledTimes(2);
	});
});
