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

function makeOkx(base: string, quote: string, priceDecimals: number): Instrument {
	const symbol = `${base}/${quote}`;
	return {
		id: `OKX:${symbol}`,
		provider: 'okx',
		assetClass: 'crypto',
		exchange: 'OKX',
		symbol,
		displayName: symbol,
		base,
		quote,
		wireSymbol: symbol,
		priceDecimals,
		volumeDecimals: 8
	};
}

function makeStock(exchange: string, symbol: string, displayName: string): Instrument {
	return {
		id: `${exchange}:${symbol}`,
		provider: 'alpaca',
		assetClass: 'us_equity',
		exchange,
		symbol,
		displayName,
		base: null,
		quote: null,
		wireSymbol: symbol,
		priceDecimals: 2,
		volumeDecimals: 0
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

const MIXED_INSTRUMENTS: Instrument[] = [
	...TEST_INSTRUMENTS,
	makeStock('NYSE', 'ZZZ', 'Zebra Corp'),
	makeStock('NASDAQ', 'AAPL', 'Apple Inc.'),
	makeStock('ARCA', 'SPY', 'SPDR S&P 500 ETF Trust'),
	makeStock('NYSE', 'BRK.B', 'Berkshire Hathaway Inc.')
];

const EXPRESSION_CATALOG: Instrument[] = [
	...MIXED_INSTRUMENTS,
	makeKraken('BTC', 'USDT', 1),
	makeOkx('BTC', 'USDT', 1),
	makeStock('NASDAQ', 'NVDA', 'NVIDIA Corporation')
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

	it('provides All, Crypto, and US Stocks filter tabs, ranks popular US Stocks first, and searches by company name', async () => {
		const onSelect = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: MIXED_INSTRUMENTS,
				usStocksAvailable: true,
				onSelect
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();

		const allTab = page.getByTestId('market-tab-all');
		const cryptoTab = page.getByTestId('market-tab-crypto');
		const stocksTab = page.getByTestId('market-tab-us_equity');
		await expect.element(allTab).toBeVisible();
		await expect.element(cryptoTab).toBeVisible();
		await expect.element(stocksTab).toBeVisible();
		await expect.element(stocksTab).toBeEnabled();

		// Switch to US Stocks tab: SPY -> AAPL -> BRK.B -> ZZZ
		await stocksTab.click();
		const stockOptions = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(stockOptions).toEqual(['ARCA:SPY', 'NASDAQ:AAPL', 'NYSE:BRK.B', 'NYSE:ZZZ']);

		// Verify company name and Exchange are displayed
		const aaplOption = document.querySelector('[data-instrument="NASDAQ:AAPL"]');
		expect(aaplOption?.textContent).toContain('AAPL');
		expect(aaplOption?.textContent).toContain('Apple Inc.');
		expect(aaplOption?.textContent).toContain('NASDAQ');

		// Switch to Crypto tab: only crypto pairs shown
		await cryptoTab.click();
		const cryptoOptions = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(cryptoOptions.every((id) => id?.startsWith('KRAKEN:'))).toBe(true);

		// Switch to All tab and search by company name "Apple"
		await allTab.click();
		const searchInput = page.getByTestId('instrument-search-input');
		await userEvent.fill(searchInput, 'Apple');
		const appleResults = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(appleResults).toEqual(['NASDAQ:AAPL']);
	});

	it('disables the US Stocks tab and shows a configuration hint when Alpaca is unavailable', async () => {
		const onSelect = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: TEST_INSTRUMENTS,
				usStocksAvailable: false,
				onSelect
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();

		const stocksTab = page.getByTestId('market-tab-us_equity');
		await expect.element(stocksTab).toBeVisible();
		await expect.element(stocksTab).toBeDisabled();

		const hint = page.getByTestId('us-stocks-config-hint');
		await expect.element(hint).toBeVisible();
		await expect
			.element(hint)
			.toHaveTextContent('Configure Alpaca in Provider Settings to enable US Stocks');
	});

	it('resolves a single-Instrument Chart Expression on Enter and preserves plain Instrument searches', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: MIXED_INSTRUMENTS,
				onSelect,
				onSelectExpression
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');

		// Plain pair search with slash still selects the plain Instrument
		await userEvent.fill(searchInput, 'BTC/USD');
		await userEvent.keyboard('{Enter}');
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'KRAKEN:BTC/USD' }));
		expect(onSelectExpression).not.toHaveBeenCalled();

		// Enter a Chart Expression: BTCUSD * 3 / 2
		await page.getByTestId('instrument-switcher-trigger').click();
		await userEvent.fill(searchInput, 'BTCUSD * 3 / 2');
		await userEvent.keyboard('{Enter}');

		expect(onSelectExpression).toHaveBeenCalledTimes(1);
		expect(onSelectExpression).toHaveBeenCalledWith('KRAKEN:BTC/USD * 3 / 2');
		await expect.element(searchInput).not.toBeInTheDocument();
	});

	it('shows an inline error for malformed expressions, constants alone, and constant-zero divisors without replacing selection', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: MIXED_INSTRUMENTS,
				onSelect,
				onSelectExpression
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');

		for (const invalid of ['BTCUSD *', '42', 'BTCUSD / 0']) {
			await userEvent.fill(searchInput, invalid);
			await userEvent.keyboard('{Enter}');
			const errorBanner = page.getByTestId('expression-error');
			await expect.element(errorBanner).toBeVisible();
			await expect.element(searchInput).toBeVisible();
			expect(onSelect).not.toHaveBeenCalled();
			expect(onSelectExpression).not.toHaveBeenCalled();
		}

		// Escape cancels without changing selection
		await userEvent.keyboard('{Escape}');
		await expect.element(searchInput).not.toBeInTheDocument();
		expect(onSelect).not.toHaveBeenCalled();
		expect(onSelectExpression).not.toHaveBeenCalled();
	});

	it('preserves BTCUSD, BTC/USD, and BTC-USD plain searches while recognizing AAPL/NVDA, AAPL-NVDA, and BRK.B / AAPL', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: EXPRESSION_CATALOG,
				onSelect,
				onSelectExpression
			}
		});

		const trigger = page.getByTestId('instrument-switcher-trigger');
		const searchInput = page.getByTestId('instrument-search-input');

		for (const plain of ['BTCUSD', 'BTC/USD', 'BTC-USD']) {
			await trigger.click();
			await userEvent.fill(searchInput, plain);
			await userEvent.keyboard('{Enter}');
		}
		expect(onSelect).toHaveBeenCalledTimes(3);
		expect(onSelectExpression).not.toHaveBeenCalled();

		for (const [draft, expected] of [
			['AAPL/NVDA', 'NASDAQ:AAPL / NASDAQ:NVDA'],
			['AAPL-NVDA', 'NASDAQ:AAPL - NASDAQ:NVDA'],
			['BRK.B / AAPL', 'NYSE:BRK.B / NASDAQ:AAPL']
		] as const) {
			await trigger.click();
			await userEvent.fill(searchInput, draft);
			await userEvent.keyboard('{Enter}');
			expect(onSelectExpression).toHaveBeenLastCalledWith(expected);
		}
		expect(onSelectExpression).toHaveBeenCalledTimes(3);
	});

	it('replaces only the operand at the cursor via keyboard navigation or click without losing the rest of the draft', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: EXPRESSION_CATALOG,
				onSelect,
				onSelectExpression
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');

		// Autocomplete right-hand operand via ArrowDown + Enter
		await userEvent.fill(searchInput, 'AAPL / nv');
		const rightOptions = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(rightOptions).toEqual(['NASDAQ:NVDA']);

		await userEvent.keyboard('{ArrowDown}{Enter}');
		await expect.element(searchInput).toHaveValue('AAPL / NVDA');
		expect(onSelectExpression).not.toHaveBeenCalled();

		// Move cursor to left operand, change to BRK, and replace only the left operand by click
		const inputNode = document.querySelector(
			'[data-testid="instrument-search-input"]'
		) as HTMLInputElement;
		inputNode.setSelectionRange(0, 4);
		await userEvent.keyboard('BRK');
		await expect.element(searchInput).toHaveValue('BRK / NVDA');

		const leftOptions = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(leftOptions).toEqual(['NYSE:BRK.B']);

		await page.getByTestId('instrument-option').first().click();
		await expect.element(searchInput).toHaveValue('BRK.B / NVDA');

		// Press Enter to apply the edited expression
		await userEvent.keyboard('{Enter}');
		expect(onSelectExpression).toHaveBeenCalledTimes(1);
		expect(onSelectExpression).toHaveBeenCalledWith('NYSE:BRK.B / NASDAQ:NVDA');
	});

	it('requires an explicit Exchange for ambiguous operands and resolves them in place', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: EXPRESSION_CATALOG,
				onSelect,
				onSelectExpression
			}
		});

		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');

		await userEvent.fill(searchInput, 'BTCUSDT / ETHUSD');
		await userEvent.keyboard('{Enter}');

		// Ambiguity blocks submission, highlights input, and lists the Exchange choices
		await expect.element(page.getByTestId('expression-error')).toBeVisible();
		await expect.element(searchInput).toHaveAttribute('aria-invalid', 'true');
		await expect.element(searchInput).toHaveValue('BTCUSDT / ETHUSD');
		expect(onSelectExpression).not.toHaveBeenCalled();

		const candidates = Array.from(
			document.querySelectorAll('[data-testid="instrument-option"]')
		).map((el) => el.getAttribute('data-instrument'));
		expect(candidates).toEqual(['KRAKEN:BTC/USDT', 'OKX:BTC/USDT']);

		// Select OKX:BTC/USDT via keyboard (ArrowDown -> KRAKEN, ArrowDown -> OKX, Enter)
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
		await expect.element(searchInput).toHaveValue('OKX:BTC/USDT / ETHUSD');
		await expect.element(page.getByTestId('expression-error')).not.toBeInTheDocument();

		// Now Enter resolves unique ETHUSD automatically and applies
		await userEvent.keyboard('{Enter}');
		expect(onSelectExpression).toHaveBeenCalledTimes(1);
		expect(onSelectExpression).toHaveBeenCalledWith('OKX:BTC/USDT / KRAKEN:ETH/USD');
	});

	it('shows a compact header with qualifiers where needed and reopens fully qualified text on click', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		const { rerender } = await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'NASDAQ:AAPL / NASDAQ:NVDA',
				instruments: EXPRESSION_CATALOG,
				onSelect,
				onSelectExpression
			}
		});

		// Unique operands render compactly without Exchange qualifiers
		await expect.element(page.getByTestId('active-instrument')).toHaveTextContent('AAPL / NVDA');

		// Clicking header reopens fully qualified text
		await page.getByTestId('instrument-switcher-trigger').click();
		const searchInput = page.getByTestId('instrument-search-input');
		await expect.element(searchInput).toHaveValue('NASDAQ:AAPL / NASDAQ:NVDA');
		await userEvent.keyboard('{Escape}');

		// Ambiguous operands keep Exchange qualifiers in the compact header
		await rerender({
			activeInstrument: 'KRAKEN:BTC/USDT / OKX:BTC/USDT',
			instruments: EXPRESSION_CATALOG,
			onSelect,
			onSelectExpression
		});
		await expect
			.element(page.getByTestId('active-instrument'))
			.toHaveTextContent('KRAKEN:BTCUSDT / OKX:BTCUSDT');

		await page.getByTestId('instrument-switcher-trigger').click();
		await expect.element(searchInput).toHaveValue('KRAKEN:BTC/USDT / OKX:BTC/USDT');
	});

	it('accepts expressions at exact complexity limits (10 Instruments, 512 chars, 16 parens) and rejects one above each with inline feedback', async () => {
		const onSelect = vi.fn();
		const onSelectExpression = vi.fn();
		const limitCatalog: Instrument[] = [
			...EXPRESSION_CATALOG,
			makeStock('NASDAQ', 'MSFT', 'Microsoft Corp.'),
			makeStock('NASDAQ', 'GOOG', 'Alphabet Inc.'),
			makeStock('NASDAQ', 'AMZN', 'Amazon.com Inc.'),
			makeStock('NASDAQ', 'META', 'Meta Platforms Inc.')
		];

		await render(InstrumentSwitcher, {
			target: createHost(),
			props: {
				activeInstrument: 'KRAKEN:BTC/USD',
				instruments: limitCatalog,
				onSelect,
				onSelectExpression
			}
		});

		const trigger = page.getByTestId('instrument-switcher-trigger');
		const searchInput = page.getByTestId('instrument-search-input');
		const errorBanner = page.getByTestId('expression-error');

		// 1. 513 chars rejected, 512 chars accepted
		await trigger.click();
		const over513 = `BTCUSD + 1000${' + 1'.repeat(125)}`;
		expect(over513.length).toBe(513);
		await userEvent.fill(searchInput, over513);
		await userEvent.keyboard('{Enter}');
		await expect.element(errorBanner).toBeVisible();
		await expect
			.element(errorBanner)
			.toHaveTextContent('Expression exceeds the maximum length of 512 characters.');
		expect(onSelectExpression).not.toHaveBeenCalled();

		const exact512 = `BTCUSD + 100${' + 1'.repeat(125)}`;
		expect(exact512.length).toBe(512);
		await userEvent.fill(searchInput, exact512);
		await userEvent.keyboard('{Enter}');
		expect(onSelectExpression).toHaveBeenCalledTimes(1);
		expect(onSelectExpression).toHaveBeenLastCalledWith(
			`KRAKEN:BTC/USD + 100${' + 1'.repeat(125)}`
		);
		await expect.element(searchInput).not.toBeInTheDocument();

		// 2. 17 paren levels rejected, 16 paren levels accepted
		await trigger.click();
		await userEvent.fill(searchInput, `${'('.repeat(17)}BTCUSD * 2${')'.repeat(17)}`);
		await userEvent.keyboard('{Enter}');
		await expect.element(errorBanner).toBeVisible();
		await expect
			.element(errorBanner)
			.toHaveTextContent('Parentheses cannot be nested more than 16 levels deep.');
		expect(onSelectExpression).toHaveBeenCalledTimes(1);

		await userEvent.fill(searchInput, `${'('.repeat(16)}BTCUSD * 2${')'.repeat(16)}`);
		await userEvent.keyboard('{Enter}');
		expect(onSelectExpression).toHaveBeenCalledTimes(2);
		expect(onSelectExpression).toHaveBeenLastCalledWith('KRAKEN:BTC/USD * 2');
		await expect.element(searchInput).not.toBeInTheDocument();

		// 3. 11 distinct Instruments rejected, 10 distinct Instruments (with repeats & separate Exchanges) accepted
		const tenDistinctWithRepeats =
			'BTCUSD + KRAKEN:BTCUSDT + OKX:BTCUSDT + ETHUSD + AAPL + NVDA + BRK.B + MSFT + GOOG + AMZN + AAPL';
		await trigger.click();
		await userEvent.fill(searchInput, `${tenDistinctWithRepeats} + META`);
		await userEvent.keyboard('{Enter}');
		await expect.element(errorBanner).toBeVisible();
		await expect
			.element(errorBanner)
			.toHaveTextContent('Expressions can include at most 10 distinct Instruments.');
		expect(onSelectExpression).toHaveBeenCalledTimes(2);

		await userEvent.fill(searchInput, tenDistinctWithRepeats);
		await userEvent.keyboard('{Enter}');
		expect(onSelectExpression).toHaveBeenCalledTimes(3);
		await expect.element(searchInput).not.toBeInTheDocument();
		expect(onSelect).not.toHaveBeenCalled();
	});
});
