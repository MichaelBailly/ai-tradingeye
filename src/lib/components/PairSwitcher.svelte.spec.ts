import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Pair } from '#lib/types/market.ts';
import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';
import PairSwitcher from './PairSwitcher.svelte';

const TEST_PAIRS: Pair[] = [
	{
		id: 'XXBTZUSD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wsSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'XETHZUSD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wsSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'XETHZEUR',
		displayName: 'ETH/EUR',
		base: 'ETH',
		quote: 'EUR',
		wsSymbol: 'ETH/EUR',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'SOLUSD',
		displayName: 'SOL/USD',
		base: 'SOL',
		quote: 'USD',
		wsSymbol: 'SOL/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'DOGEUSD',
		displayName: 'DOGE/USD',
		base: 'DOGE',
		quote: 'USD',
		wsSymbol: 'DOGE/USD',
		priceDecimals: 5,
		volumeDecimals: 8
	},
	{
		id: 'STETHUSD',
		displayName: 'STETH/USD',
		base: 'STETH',
		quote: 'USD',
		wsSymbol: 'STETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	}
];

describe('PairSwitcher.svelte', () => {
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

	it('displays active Pair, opens on click, and closes on Escape or outside click', async () => {
		const onSelect = vi.fn();
		await render(PairSwitcher, {
			target: createHost(),
			props: {
				activePair: 'BTC/USD',
				pairs: TEST_PAIRS,
				onSelect
			}
		});

		const trigger = page.getByTestId('pair-switcher-trigger');
		await expect.element(trigger).toBeVisible();
		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('BTC/USD');

		// Open via click
		await trigger.click();
		const searchInput = page.getByTestId('pair-search-input');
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
		await render(PairSwitcher, {
			target: createHost(),
			props: {
				activePair: 'BTC/USD',
				pairs: TEST_PAIRS,
				onSelect
			}
		});

		const searchInput = page.getByTestId('pair-search-input');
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

	it('filters pairs with popular USD/EUR ranked first and selects via ArrowDown/ArrowUp/Enter', async () => {
		const onSelect = vi.fn();
		await render(PairSwitcher, {
			target: createHost(),
			props: {
				activePair: 'BTC/USD',
				pairs: TEST_PAIRS,
				onSelect
			}
		});

		await page.getByTestId('pair-switcher-trigger').click();
		const searchInput = page.getByTestId('pair-search-input');
		await userEvent.fill(searchInput, 'eth');

		// Verify ranking: ETH/USD, ETH/EUR, STETH/USD
		const options = Array.from(document.querySelectorAll('[data-testid="pair-option"]')).map((el) =>
			el.getAttribute('data-pair')
		);
		expect(options).toEqual(['ETH/USD', 'ETH/EUR', 'STETH/USD']);

		// Navigate down to ETH/EUR, down to STETH/USD, up back to ETH/EUR, then Enter
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}');

		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({
				displayName: 'ETH/EUR',
				priceDecimals: 2
			})
		);
		await expect.element(searchInput).not.toBeInTheDocument();
	});

	it('suppresses global chart keyboard shortcuts while focus is inside the Pair search input', async () => {
		const onSelect = vi.fn();
		const chartShortcutFired = vi.fn();

		const globalListener = (event: KeyboardEvent) => {
			if (shouldSuppressChartShortcuts(event.target)) return;
			chartShortcutFired(event.key);
		};
		window.addEventListener('keydown', globalListener);

		try {
			await render(PairSwitcher, {
				target: createHost(),
				props: {
					activePair: 'BTC/USD',
					pairs: TEST_PAIRS,
					onSelect
				}
			});

			await page.getByTestId('pair-switcher-trigger').click();
			const searchInput = page.getByTestId('pair-search-input');
			await expect.element(searchInput).toHaveFocus();

			await userEvent.keyboard('123r');
			expect(chartShortcutFired).not.toHaveBeenCalled();
			await expect.element(searchInput).toHaveValue('123r');
		} finally {
			window.removeEventListener('keydown', globalListener);
		}
	});
});
