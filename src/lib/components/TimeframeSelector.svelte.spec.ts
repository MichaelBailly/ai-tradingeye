import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { TIMEFRAMES, type Timeframe } from '#lib/types/market.ts';
import TimeframeSelector from './TimeframeSelector.svelte';

describe('TimeframeSelector.svelte', () => {
	it('displays all five Timeframe buttons with active state and calls onSelect on click', async () => {
		const onSelect = vi.fn<(tf: Timeframe) => void>();
		await render(TimeframeSelector, {
			props: {
				timeframe: '1D',
				onSelect
			}
		});

		for (const tf of TIMEFRAMES) {
			const btn = page.getByTestId(`timeframe-btn-${tf}`);
			await expect.element(btn).toBeVisible();
			await expect.element(btn).toHaveAttribute('aria-pressed', tf === '1D' ? 'true' : 'false');
		}

		await page.getByTestId('timeframe-btn-4H').click();
		expect(onSelect).toHaveBeenCalledWith('4H');

		await page.getByTestId('timeframe-btn-1M').click();
		expect(onSelect).toHaveBeenCalledWith('1M');
	});

	it('switches Timeframe on keys 1-5 when no text input is focused, and ignores keys inside inputs', async () => {
		const onSelect = vi.fn<(tf: Timeframe) => void>();
		const host = document.createElement('div');
		const input = document.createElement('input');
		input.type = 'text';
		input.setAttribute('data-testid', 'unrelated-input');
		host.appendChild(input);
		document.body.appendChild(host);

		try {
			await render(TimeframeSelector, {
				target: host,
				props: {
					timeframe: '1D',
					onSelect
				}
			});

			// Ensure input is not focused
			input.blur();
			await userEvent.keyboard('1');
			await userEvent.keyboard('2');
			await userEvent.keyboard('3');
			await userEvent.keyboard('4');
			await userEvent.keyboard('5');

			expect(onSelect.mock.calls.map((c) => c[0])).toEqual(['1H', '4H', '1D', '1W', '1M']);

			// Focus text input -> keys 1-5 must be ignored
			onSelect.mockClear();
			input.focus();
			await userEvent.keyboard('12345');
			expect(onSelect).not.toHaveBeenCalled();
		} finally {
			host.remove();
		}
	});
});
