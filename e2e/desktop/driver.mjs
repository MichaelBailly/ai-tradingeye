import { setTimeout as delay } from 'node:timers/promises';
let page, application;
export function setPage(value, app) {
	application = app;
	page = value;
	page.setDefaultTimeout(10000);
}
export function $(selector, root = page) {
	const match = selector.match(/^(.+?)(\*?=)([^"\]]+)$/);
	const locator = match
		? root.locator(match[1]).filter({
				hasText:
					match[2] === '*=' ? match[3] : new RegExp('^\\s*' + RegExp.escape(match[3]) + '\\s*$')
			})
		: root.locator(selector);
	return {
		locator,
		$: (selector) => $(selector, locator),
		click: () => locator.click(),
		setValue: (value) => locator.fill(value),
		isEnabled: () => locator.isEnabled(),
		isExisting: async () => (await locator.count()) > 0,
		isDisplayed: () => locator.isVisible(),
		getAttribute: (key) => locator.getAttribute(key),
		getText: () => locator.textContent(),
		waitForExist: (options) => locator.waitFor({ ...options, state: 'attached' }),
		waitForDisplayed: (options) => locator.waitFor(options),
		waitForClickable: (options) => locator.click({ ...options, trial: true })
	};
}
export const browser = {
	hide: () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()),
	emulateReducedMotion: (value) =>
		page.emulateMedia({ reducedMotion: value ? 'reduce' : 'no-preference' }),
	minimize: () =>
		application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize()),
	restore: () =>
		application.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows()[0];
			win.restore();
			win.show();
		}),
	requestClose: () =>
		application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()),
	async waitUntil(check, { timeout, timeoutMsg }) {
		const until = Date.now() + timeout;
		while (!(await check())) {
			if (Date.now() > until)
				throw new Error(timeoutMsg + '\n' + (await page.locator('body').innerText()));
			await delay(50);
		}
	},
	keys: (key) => page.keyboard.press(key),
	pause: delay,
	refresh: () => page.reload(),
	execute: (fn, element, value) =>
		element ? element.locator.evaluate(fn, value) : page.evaluate(fn),
	action(type) {
		const steps = [];
		return {
			move({ origin, x, y }) {
				steps.push(async () => {
					const box = await origin.locator.boundingBox();
					await page.mouse.move(box.x + box.width / 2 + x, box.y + box.height / 2 + y, {
						steps: 5
					});
				});
				return this;
			},
			down() {
				steps.push(() => (type === 'key' ? page.keyboard.down('Control') : page.mouse.down()));
				return this;
			},
			up() {
				steps.push(() => (type === 'key' ? page.keyboard.up('Control') : page.mouse.up()));
				return this;
			},
			async perform() {
				for (const step of steps) await step();
			}
		};
	}
};
