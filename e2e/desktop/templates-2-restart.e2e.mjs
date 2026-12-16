import assert from 'node:assert/strict';

async function dragOnCanvas(canvas, fromX, fromY, toX, toY) {
	await browser
		.action('pointer', { parameters: { pointerType: 'mouse' } })
		.move({ origin: canvas, x: fromX, y: fromY })
		.down()
		.move({ origin: canvas, x: toX, y: toY, duration: 80 })
		.up()
		.perform();
}

describe('Desktop Drawing Templates restart persistence (fresh native process)', () => {
	it('restores saved Drawing Template after full desktop app restart, applies independent copy, and confirms delete', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-candle-count')) > 0,
			{
				timeout: 20_000,
				timeoutMsg: 'Expected chart candles to load after restart'
			}
		);

		const initialCount = Number(await chartPage.getAttribute('data-drawing-count'));
		const canvas = await $('[data-testid="candlestick-canvas"]');
		await canvas.waitForDisplayed({ timeout: 10_000 });

		// Draw a fresh Rectangle and open its settings modal
		await $('[data-testid="tool-rectangle"]').click();
		await dragOnCanvas(canvas, -30, -30, 80, 50);

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-drawing-count')) === initialCount + 1,
			{
				timeout: 10_000,
				timeoutMsg: 'Expected Rectangle drawing to be created after restart'
			}
		);

		// Click on the top border of the newly created Rectangle to select it and show its floating toolbar
		await browser
			.action('pointer', { parameters: { pointerType: 'mouse' } })
			.move({ origin: canvas, x: 25, y: -30 })
			.down()
			.up()
			.perform();

		const settingsBtn = await $('[data-testid="toolbar-settings-btn"]');
		await settingsBtn.waitForDisplayed({ timeout: 10_000 });
		await settingsBtn.click();

		const modal = await $('[data-testid="rectangle-settings-modal"]');
		await modal.waitForDisplayed({ timeout: 10_000 });

		// Verify "Demand Zone" persisted across full desktop app restart
		const templateSelect = await modal.$('select[aria-label="Drawing Template"]');
		await templateSelect.waitForDisplayed({ timeout: 10_000 });
		const demandOption = await templateSelect.$('option=Demand Zone');
		await demandOption.waitForExist({ timeout: 10_000 });
		const demandId = await demandOption.getAttribute('value');
		assert.ok(demandId, 'Expected Demand Zone option to have a non-empty template ID');
		await browser.execute(
			(selectEl, value) => {
				selectEl.value = value;
				selectEl.dispatchEvent(new Event('input', { bubbles: true }));
				selectEl.dispatchEvent(new Event('change', { bubbles: true }));
			},
			templateSelect,
			demandId
		);

		// Switch border width to 1px first, then apply "Demand Zone" (which has 4px)
		await $('[data-testid="settings-border-width-1"]').click();
		const applyBtn = await modal.$('button=Apply template');
		await browser.waitUntil(async () => applyBtn.isEnabled(), {
			timeout: 5_000,
			timeoutMsg: 'Expected Apply template button to be enabled after selecting Demand Zone'
		});
		await applyBtn.click();

		await browser.waitUntil(
			async () =>
				(await $('[data-testid="settings-border-width-4"]').getAttribute('aria-pressed')) ===
				'true',
			{
				timeout: 10_000,
				timeoutMsg: 'Expected Apply template to copy 4px borderWidth onto the Rectangle'
			}
		);

		// Delete "Demand Zone" via confirmation dialog and verify Drawing keeps its independent copy
		await modal.$('button=Delete template').click();
		const confirmDeleteBtn = await modal.$('button=Confirm delete');
		await confirmDeleteBtn.waitForDisplayed({ timeout: 10_000 });
		await confirmDeleteBtn.click();

		const deletedStatus = await modal.$('p=Drawing Template “Demand Zone” deleted.');
		await deletedStatus.waitForDisplayed({ timeout: 10_000 });

		assert.equal(
			await $('[data-testid="settings-border-width-4"]').getAttribute('aria-pressed'),
			'true'
		);
	});
});
