import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { TIMEZONE_STORAGE_KEY, type TimezoneMode } from '#lib/chart/timezone.ts';
import TimezoneToggle from './TimezoneToggle.svelte';

describe('TimezoneToggle.svelte', () => {
	beforeEach(() => {
		window.localStorage.removeItem(TIMEZONE_STORAGE_KEY);
	});

	it('defaults to Local, toggles to UTC, and persists selection across reloads', async () => {
		const changes: TimezoneMode[] = [];

		// First mount (fresh session)
		const first = await render(TimezoneToggle, {
			props: {
				onchange: (mode: TimezoneMode) => {
					changes.push(mode);
				}
			}
		});

		const localBtn = page.getByTestId('tz-local');
		const utcBtn = page.getByTestId('tz-utc');

		await expect.element(localBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(utcBtn).toHaveAttribute('aria-pressed', 'false');

		// Switch to UTC
		await utcBtn.click();

		await expect.element(utcBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(localBtn).toHaveAttribute('aria-pressed', 'false');
		expect(window.localStorage.getItem(TIMEZONE_STORAGE_KEY)).toBe('utc');
		expect(changes.at(-1)).toBe('utc');

		// Simulate reload: unmount and mount fresh instance
		await first.unmount();

		const reloadedChanges: TimezoneMode[] = [];
		await render(TimezoneToggle, {
			props: {
				onchange: (mode: TimezoneMode) => {
					reloadedChanges.push(mode);
				}
			}
		});

		await expect.element(page.getByTestId('tz-utc')).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByTestId('tz-local')).toHaveAttribute('aria-pressed', 'false');
		expect(reloadedChanges.at(-1)).toBe('utc');
	});
});
