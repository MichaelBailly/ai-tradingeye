import { createRawSnippet } from 'svelte';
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

	it('polls while initializing and gates chart children until startup reaches ready', async () => {
		const loadStartupState = vi
			.fn<() => Promise<StartupState>>()
			.mockResolvedValueOnce({ state: 'initializing' })
			.mockResolvedValueOnce({ state: 'initializing' })
			.mockResolvedValueOnce({ state: 'ready' });

		const chartContent = createRawSnippet(() => ({
			render: () => '<div data-testid="gated-chart-content">Chart Ready</div>'
		}));

		await render(DesktopStartupShell, {
			loadStartupState,
			pollIntervalMs: 10,
			children: chartContent
		});

		await expect.element(page.getByTestId('gated-chart-content')).toHaveTextContent('Chart Ready');
		expect(loadStartupState).toHaveBeenCalledTimes(3);
	});

	it('shows a recoverable storage_failure message, keeps chart gated, and restarts initialization via retryStartupState on Retry', async () => {
		const loadStartupState = vi
			.fn<() => Promise<StartupState>>()
			.mockRejectedValueOnce({
				code: 'storage_failure',
				message: 'Local storage could not be initialized.'
			})
			.mockResolvedValueOnce({ state: 'ready' });
		const retryStartupState = vi
			.fn<() => Promise<StartupState>>()
			.mockResolvedValueOnce({ state: 'initializing' });

		const chartContent = createRawSnippet(() => ({
			render: () => '<div data-testid="gated-chart-content">Chart Ready</div>'
		}));

		await render(DesktopStartupShell, {
			loadStartupState,
			retryStartupState,
			pollIntervalMs: 10,
			children: chartContent
		});

		await expect
			.element(page.getByTestId('desktop-startup-error'))
			.toHaveTextContent('Local storage could not be initialized.');
		await expect
			.element(page.getByTestId('desktop-startup-error-code'))
			.toHaveTextContent('storage_failure');
		await expect.element(page.getByTestId('gated-chart-content')).not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Retry' }).click();

		await expect.element(page.getByTestId('gated-chart-content')).toHaveTextContent('Chart Ready');
		expect(retryStartupState).toHaveBeenCalledTimes(1);
		expect(loadStartupState).toHaveBeenCalledTimes(2);
	});
});
