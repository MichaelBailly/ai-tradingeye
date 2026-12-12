import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Instrument } from '#lib/types/market.ts';
import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';
import InstrumentSwitcher from './InstrumentSwitcher.svelte';

function makeKraken(base: string, quote: string, priceDecimals: number): Instrument {
	const symbol = `${base}/${quote}`;
	return {
		id: `KRAKEN:${symbol}`,
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol,
		displayName: symbol,
		base,
		quote,
		wireSymbol: symbol,
		priceDecimals,
		volumeDecimals: 8
	};
}

const TEST_INSTRUMENTS: Instrument[] = [
	makeKraken('BTC', 'USD', 1),
	makeKraken('ETH', 'USD', 2),
	makeKraken('ETH', 'EUR', 2),
	makeKraken('SOL', 'USD', 2),
	makeKraken('DOGE', 'USD', 5),
	makeKraken('STETH', 'USD', 2)
];

describe('InstrumentSwitcher.svelte', () => {
	const hosts: HTMLDivElement[] = [];

	function createHost(): HTMLDivElement {
		for (const dock of document.querySelectorAll('devframes-dock-embedded')) {
			dock.remove();
		}
		const host = document.createElement('div');
		host.style.padding = '32px';
		document.body.appendChild(host);
		hosts.push(host);
		return host;
	}

	afterEach(() => {
		while (hosts.length > 0) {
			hosts.pop()?.remove();
		}
	});

	it('displays active Instrument, opens on click, and closes on Escape or outside click', async () => {
		const onSelect = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: TEST_INSTRUMENTS,
				onSelect
			}
		});

		const trigger = page.getByTestId('instrument-switcher-trigger');
		await expect.element(trigger).toBeVisible();
		await expect.element(page.getByTestId('active-instrument')).toHaveTextContent('KRAKEN:BTC/USD');

		// Open via click
		await trigger.click();
		const searchInput = page.getByTestId('instrument-search-input');
		await expect.element(searchInput).toBeVisible();
		await expect.element(searchInput).toHaveFocus();

		// Close via Escape
		await userEvent.keyboard('{Escape}');
		await expect.element(searchInput).not.toBeInTheDocument();

		// Open again and close via outside click
		await trigger.click();
		await expect.element(searchInput).toBeVisible();
		document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
		await expect.element(searchInput).not.toBeInTheDocument();
	});

	it('opens via / and Ctrl+K global shortcuts', async () => {
		const onSelect = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: TEST_INSTRUMENTS,
				onSelect
			}
		});

		const searchInput = page.getByTestId('instrument-search-input');
		await expect.element(searchInput).not.toBeInTheDocument();

		// Open with '/'
		await userEvent.keyboard('/');
		await expect.element(searchInput).toBeVisible();
		await expect.element(searchInput).toHaveFocus();

		// Close with Escape
		await userEvent.keyboard('{Escape}');
		await expect.element(searchInput).not.toBeInTheDocument();

		// Open with Ctrl+K
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
		await expect.element(searchInput).toBeVisible();
		await expect.element(searchInput).toHaveFocus();
	});

	it('filters instruments with popular USD/EUR ranked first and selects via ArrowDown/ArrowUp/Enter', async () => {
		const onSelect = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: TEST_INSTRUMENTS,
				onSelect
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');
		await userEvent.fill(searchInput, 'eth');

		// Verify ranking: KRAKEN:ETH/USD, KRAKEN:ETH/EUR, KRAKEN:STETH/USD
		const options = Array.from(document.querySelectorAll('[data-testid="instrument-option"]')).map(
			(el) => el.getAttribute('data-instrument')
		);
		expect(options).toEqual(['KRAKEN:ETH/USD', 'KRAKEN:ETH/EUR', 'KRAKEN:STETH/USD']);

		// Navigate down to ETH/EUR, down to STETH/USD, up back to ETH/EUR, then Enter
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}');

		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'KRAKEN:ETH/EUR',
				priceDecimals: 2
			})
		);
		await expect.element(searchInput).not.toBeInTheDocument();
	});

	it('suppresses global chart keyboard shortcuts while focus is inside the Instrument search input', async () => {
		const onSelect = vi.fn();
		const chartShortcutFired = vi.fn();

		const globalListener = (event: KeyboardEvent) => {
			if (shouldSuppressChartShortcuts(event.target)) return;
			chartShortcutFired(event.key);
		};
		window.addEventListener('keydown', globalListener);

		try {
			await render(InstrumentSwitcher, {
				target: createHost(),
				props: {
					activeInstrument: 'KRAKEN:BTC/USD',
					instruments: TEST_INSTRUMENTS,
					onSelect
				}
			});

			await page.getByTestId('instrument-switcher-trigger').click();
			const searchInput = page.getByTestId('instrument-search-input');
			await expect.element(searchInput).toHaveFocus();

			await userEvent.keyboard('123r');
			expect(chartShortcutFired).not.toHaveBeenCalled();
			await expect.element(searchInput).toHaveValue('123r');
		} finally {
			window.removeEventListener('keydown', globalListener);
		}
	});
});
