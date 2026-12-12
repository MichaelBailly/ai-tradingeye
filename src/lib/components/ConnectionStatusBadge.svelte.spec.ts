import { page } from 'vitest/browser';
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
});
