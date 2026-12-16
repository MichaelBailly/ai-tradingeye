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

describe('Desktop Drawing Templates management via Rust IPC and SQLite', () => {
	it('saves, enforces duplicate name conflict, and renames a Drawing Template persisted in SQLite', async () => {
		const chartPage = await $('[data-testid="desktop-chart-page"]');
		await chartPage.waitForExist({ timeout: 20_000 });

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-candle-count')) > 0,
			{
				timeout: 20_000,
				timeoutMsg: 'Expected chart candles to load'
			}
		);

		const initialCount = Number(await chartPage.getAttribute('data-drawing-count'));
		const canvas = await $('[data-testid="candlestick-canvas"]');
		await canvas.waitForDisplayed({ timeout: 10_000 });

		// Draw a Rectangle to open its settings dialog
		await $('[data-testid="tool-rectangle"]').click();
		await dragOnCanvas(canvas, -60, -50, 50, 30);

		await browser.waitUntil(
			async () => Number(await chartPage.getAttribute('data-drawing-count')) === initialCount + 1,
			{
				timeout: 10_000,
				timeoutMsg: 'Expected Rectangle drawing to be created'
			}
		);

		// Click on the top border of the newly created Rectangle to select it and show its floating toolbar
		await browser
			.action('pointer', { parameters: { pointerType: 'mouse' } })
			.move({ origin: canvas, x: -5, y: -50 })
			.down()
			.up()
			.perform();

		const settingsBtn = await $('[data-testid="toolbar-settings-btn"]');
		await settingsBtn.waitForDisplayed({ timeout: 10_000 });
		await settingsBtn.click();

		const modal = await $('[data-testid="rectangle-settings-modal"]');
		await modal.waitForDisplayed({ timeout: 10_000 });

		// Customize border width to 4px before saving template
		await $('[data-testid="settings-border-width-4"]').click();
		await browser.waitUntil(
			async () =>
				(await $('[data-testid="settings-border-width-4"]').getAttribute('aria-pressed')) ===
				'true',
			{ timeout: 5_000, timeoutMsg: 'Expected 4px border width to be active before saving' }
		);

		// 1. Save a new Drawing Template
		const nameInput = await modal.$('input[aria-label="Drawing Template name"]');
		await nameInput.setValue('  Support Zone  ');
		await modal.$('button=Save as template').click();

		const savedStatus = await modal.$('p=Drawing Template “Support Zone” saved.');
		await savedStatus.waitForDisplayed({ timeout: 10_000 });

		// 2. Duplicate case-insensitive name triggers visible conflict error
		await nameInput.setValue('support zone');
		await modal.$('button=Save as template').click();
		const conflictAlert = await modal.$('[role="alert"]');
		await conflictAlert.waitForDisplayed({ timeout: 10_000 });
		const alertText = await conflictAlert.getText();
		assert.match(alertText, /already exists/i);

		// 3. Rename template to "Demand Zone"
		await modal.$('button=Rename template').click();
		const renameInput = await modal.$('input[aria-label="New Drawing Template name"]');
		await renameInput.waitForDisplayed({ timeout: 10_000 });
		await renameInput.setValue('Demand Zone');
		await modal.$('button=Save name').click();

		const renamedStatus = await modal.$('p=Drawing Template renamed to “Demand Zone”.');
		await renamedStatus.waitForDisplayed({ timeout: 10_000 });

		const templateSelect = await modal.$('select[aria-label="Drawing Template"]');
		const optionText = await templateSelect.$('option=Demand Zone').getText();
		assert.equal(optionText, 'Demand Zone');
	});
});
