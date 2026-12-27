import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronApplication, Locator, Page } from 'playwright';
import { $, browser, normalizeKeys, setPage } from './driver.mjs';

function createFakeLocator() {
	const locator = {
		click: vi.fn(() => Promise.resolve()),
		fill: vi.fn(() => Promise.resolve()),
		inputValue: vi.fn(() => Promise.resolve('43500')),
		isEnabled: vi.fn(() => Promise.resolve(true)),
		count: vi.fn(() => Promise.resolve(1)),
		isVisible: vi.fn(() => Promise.resolve(true)),
		getAttribute: vi.fn(() => Promise.resolve(null)),
		textContent: vi.fn(() => Promise.resolve('')),
		waitFor: vi.fn(() => Promise.resolve()),
		locator: vi.fn(() => locator),
		filter: vi.fn(() => locator)
	};
	return locator;
}

describe('e2e/desktop/driver', () => {
	let fakeLocator: ReturnType<typeof createFakeLocator>;
	let pressSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		fakeLocator = createFakeLocator();
		pressSpy = vi.fn(() => Promise.resolve());
		const fakePage = {
			setDefaultTimeout: vi.fn(),
			locator: vi.fn(() => fakeLocator),
			keyboard: {
				press: pressSpy,
				down: vi.fn(() => Promise.resolve()),
				up: vi.fn(() => Promise.resolve())
			}
		} as unknown as Page;
		setPage(fakePage, {} as ElectronApplication);
	});

	describe('element helpers', () => {
		it('exposes getValue via locator.inputValue', async () => {
			const value = await $('[data-testid="price"]').getValue();
			expect(value).toBe('43500');
			expect(fakeLocator.inputValue).toHaveBeenCalledTimes(1);
		});

		it('maps waitForExist default and reverse: true to attached/detached', async () => {
			await $('#el').waitForExist({ timeout: 5000 });
			expect(fakeLocator.waitFor).toHaveBeenLastCalledWith({
				timeout: 5000,
				state: 'attached'
			});

			await $('#el').waitForExist({ timeout: 2500, reverse: true });
			expect(fakeLocator.waitFor).toHaveBeenLastCalledWith({
				timeout: 2500,
				state: 'detached'
			});
		});

		it('maps waitForDisplayed default and reverse: true to visible/hidden', async () => {
			await $('#el').waitForDisplayed({ timeout: 3000 });
			expect(fakeLocator.waitFor).toHaveBeenLastCalledWith({
				timeout: 3000,
				state: 'visible'
			});

			await $('#el').waitForDisplayed({ timeout: 3000, reverse: true });
			expect(fakeLocator.waitFor).toHaveBeenLastCalledWith({
				timeout: 3000,
				state: 'hidden'
			});
		});

		it('throws loudly on unsupported options for waitFor* helpers', () => {
			expect(() =>
				$('#el').waitForExist({ timeout: 1000, interval: 100 } as unknown as {
					timeout?: number;
				})
			).toThrow(/unsupported option\(s\): interval/i);

			expect(() =>
				$('#el').waitForDisplayed({ foo: true } as unknown as { timeout?: number })
			).toThrow(/unsupported option\(s\): foo/i);

			expect(() =>
				$('#el').waitForClickable({ reverse: true } as unknown as { timeout?: number })
			).toThrow(/unsupported option\(s\): reverse/i);
		});

		it('passes valid timeout to waitForClickable trial click', async () => {
			await $('#btn').waitForClickable({ timeout: 4000 });
			expect(fakeLocator.click).toHaveBeenCalledWith({ timeout: 4000, trial: true });
		});

		it('supports nested $ scoping', () => {
			const child = $('#parent').$('.child');
			expect(child.locator).toBe(fakeLocator as unknown as Locator);
			expect(fakeLocator.locator).toHaveBeenCalledWith('.child');
		});
	});

	describe('browser.keys / normalizeKeys', () => {
		it('passes single key strings and Playwright chords directly', async () => {
			await browser.keys('Escape');
			expect(pressSpy).toHaveBeenLastCalledWith('Escape');

			await browser.keys('Control+c');
			expect(pressSpy).toHaveBeenLastCalledWith('Control+c');
		});

		it('joins WebdriverIO-style key arrays with "+"', async () => {
			await browser.keys(['Control', 'c']);
			expect(pressSpy).toHaveBeenLastCalledWith('Control+c');

			await browser.keys(['Control', 'Shift', 'z']);
			expect(pressSpy).toHaveBeenLastCalledWith('Control+Shift+z');
		});

		it('throws on invalid key inputs', () => {
			expect(() => normalizeKeys('')).toThrow(TypeError);
			expect(() => normalizeKeys([])).toThrow(TypeError);
			expect(() => normalizeKeys(['Control', ''])).toThrow(TypeError);
			expect(() => normalizeKeys(123 as unknown as string)).toThrow(TypeError);
		});
	});
});
