import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import IndicatorsMenu from './IndicatorsMenu.svelte';

async function renderMenu() {
	const onToggleRsi = vi.fn<() => void>();
	const onToggleBollinger = vi.fn<() => void>();
	const outside = document.createElement('button');
	outside.textContent = 'Outside';
	document.body.appendChild(outside);
	const host = document.createElement('div');
	document.body.appendChild(host);
	await render(IndicatorsMenu, {
		target: host,
		props: {
			rsiEnabled: false,
			rsiLength: 14,
			bollingerEnabled: true,
			bollingerLength: 20,
			bollingerMultiplier: 2,
			onToggleRsi,
			onToggleBollinger
		}
	});
	return { onToggleRsi, onToggleBollinger, outside };
}

describe('IndicatorsMenu.svelte', () => {
	it('opens a menu listing indicators with their parameters and toggles them', async () => {
		const { onToggleRsi, onToggleBollinger } = await renderMenu();
		const trigger = page.getByRole('button', { name: 'Indicators' });
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');

		await trigger.click();
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(page.getByTestId('indicators-menu')).toBeVisible();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI', exact: true }))
			.not.toBeChecked();
		await expect.element(page.getByRole('checkbox', { name: 'Bollinger Bands' })).toBeChecked();
		await expect.element(page.getByTestId('indicator-params-rsi')).toHaveTextContent('14');
		await expect.element(page.getByTestId('indicator-params-bollinger')).toHaveTextContent('20, 2');

		await page.getByRole('checkbox', { name: 'RSI', exact: true }).click();
		await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
		expect(onToggleRsi).toHaveBeenCalledOnce();
		expect(onToggleBollinger).toHaveBeenCalledOnce();
		await expect.element(page.getByTestId('indicators-menu')).toBeVisible();
	});

	it('closes on click outside, on Escape, and when the trigger is clicked again', async () => {
		const { outside } = await renderMenu();
		const trigger = page.getByRole('button', { name: 'Indicators' });
		const menu = page.getByTestId('indicators-menu');

		await trigger.click();
		await expect.element(menu).toBeVisible();
		await page.elementLocator(outside).click();
		await expect.element(menu).not.toBeInTheDocument();
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');

		await trigger.click();
		await expect.element(menu).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(menu).not.toBeInTheDocument();

		await trigger.click();
		await expect.element(menu).toBeVisible();
		await trigger.click();
		await expect.element(menu).not.toBeInTheDocument();
	});
});
