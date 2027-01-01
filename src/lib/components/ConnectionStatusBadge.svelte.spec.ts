import { page, userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ConnectionStatusBadge from './ConnectionStatusBadge.svelte';

describe('ConnectionStatusBadge', () => {
	it.each([
		{ status: 'live', label: 'Live', tooltip: 'Connected to live stream' },
		{
			status: 'delayed',
			label: 'Delayed 15m',
			tooltip: 'Streaming 15-minute delayed US market data'
		},
		{
			status: 'market_closed',
			label: 'Market Closed',
			tooltip: 'US equity market is currently closed'
		},
		{
			status: 'reconnecting',
			label: 'Reconnecting',
			tooltip: 'Reconnecting to live stream…'
		},
		{ status: 'stale', label: 'Stale', tooltip: 'Serving cached SQLite data' }
	] as const)('renders "$label" for status="$status"', async ({ status, label, tooltip }) => {
		await render(ConnectionStatusBadge, { status });
		const badge = page.getByTestId('connection-status');
		await expect.element(badge).toHaveAttribute('data-status', status);
		await expect.element(badge).toHaveTextContent(label);
		await expect.element(badge).toHaveAttribute('title', tooltip);
	});

	it('uses the provided error message as tooltip when status is stale', async () => {
		await render(ConnectionStatusBadge, { status: 'stale', error: 'Alpaca API unavailable' });
		const badge = page.getByTestId('connection-status');
		await expect.element(badge).toHaveAttribute('data-status', 'stale');
		await expect.element(badge).toHaveAttribute('title', 'Alpaca API unavailable');
	});

	it('opens an inspectable constituent status popover for Chart Expressions and dismisses on Escape', async () => {
		await render(ConnectionStatusBadge, {
			status: 'delayed',
			constituents: [
				{
					instrument: 'KRAKEN:BTC/USD',
					status: 'live',
					stale: false,
					unavailable: false,
					error: null
				},
				{
					instrument: 'NASDAQ:AAPL',
					status: 'delayed',
					stale: false,
					unavailable: false,
					error: null
				}
			]
		});

		const badge = page.getByTestId('connection-status');
		await expect.element(badge).toHaveAttribute('data-status', 'delayed');
		await expect.element(badge).toHaveTextContent('Delayed 15m');
		await expect.element(badge).toHaveAttribute('aria-expanded', 'false');

		await badge.click();
		await expect.element(badge).toHaveAttribute('aria-expanded', 'true');
		const popover = page.getByTestId('constituent-status-popover');
		await expect.element(popover).toBeVisible();
		await expect.element(popover.getByText('KRAKEN:BTC/USD')).toBeVisible();
		await expect.element(popover.getByText('Live')).toBeVisible();
		await expect.element(popover.getByText('NASDAQ:AAPL')).toBeVisible();
		await expect.element(popover.getByText('Delayed 15m')).toBeVisible();

		await userEvent.keyboard('{Escape}');
		await expect.element(popover).not.toBeInTheDocument();
		await expect.element(badge).toHaveAttribute('aria-expanded', 'false');
	});

	it('surfaces unavailable constituent failure details and market_closed distinctly in the popover', async () => {
		await render(ConnectionStatusBadge, {
			status: 'stale',
			error: 'NASDAQ:AAPL: Alpaca feed unavailable',
			constituents: [
				{
					instrument: 'KRAKEN:BTC/USD',
					status: 'market_closed',
					stale: false,
					unavailable: false,
					error: null
				},
				{
					instrument: 'NASDAQ:AAPL',
					status: 'stale',
					stale: true,
					unavailable: true,
					error: 'Alpaca feed unavailable'
				}
			]
		});

		await page.getByTestId('connection-status').click();
		const popover = page.getByTestId('constituent-status-popover');
		await expect.element(popover).toBeVisible();
		await expect.element(popover.getByText('Market Closed')).toBeVisible();
		await expect.element(popover.getByText('NASDAQ:AAPL')).toBeVisible();
		await expect.element(popover.getByText('Stale')).toBeVisible();
		await expect.element(popover.getByText('Alpaca feed unavailable')).toBeVisible();
	});
});
