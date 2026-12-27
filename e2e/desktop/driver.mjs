// @ts-check
import { setTimeout as delay } from 'node:timers/promises';

/**
 * @typedef {import('playwright').Page} Page
 * @typedef {import('playwright').ElectronApplication} ElectronApplication
 * @typedef {import('playwright').Locator} Locator
 */

/**
 * @typedef {object} WaitForOptions
 * @property {number} [timeout]
 * @property {boolean} [reverse]
 */

/**
 * @typedef {object} WaitForClickableOptions
 * @property {number} [timeout]
 */

/**
 * @typedef {object} WaitUntilOptions
 * @property {number} timeout
 * @property {string} [timeoutMsg]
 */

/**
 * @typedef {object} DriverElement
 * @property {Locator} locator
 * @property {(selector: string) => DriverElement} $
 * @property {() => Promise<void>} click
 * @property {(value: string) => Promise<void>} setValue
 * @property {() => Promise<string>} getValue
 * @property {() => Promise<boolean>} isEnabled
 * @property {() => Promise<boolean>} isExisting
 * @property {() => Promise<boolean>} isDisplayed
 * @property {(key: string) => Promise<string | null>} getAttribute
 * @property {() => Promise<string | null>} getText
 * @property {(options?: WaitForOptions) => Promise<void>} waitForExist
 * @property {(options?: WaitForOptions) => Promise<void>} waitForDisplayed
 * @property {(options?: WaitForClickableOptions) => Promise<void>} waitForClickable
 */

/**
 * @typedef {object} MoveActionOptions
 * @property {DriverElement} origin
 * @property {number} x
 * @property {number} y
 */

/**
 * @typedef {object} DriverActionBuilder
 * @property {(options: MoveActionOptions) => DriverActionBuilder} move
 * @property {() => DriverActionBuilder} down
 * @property {() => DriverActionBuilder} up
 * @property {() => Promise<void>} perform
 */

/** @type {Page} */
let page;
/** @type {ElectronApplication} */
let application;

/**
 * @param {string} methodName
 * @param {unknown} options
 * @param {readonly string[]} allowedKeys
 */
function assertAllowedOptions(methodName, options, allowedKeys) {
	if (options == null) return;
	if (typeof options !== 'object' || Array.isArray(options)) {
		throw new TypeError(`${methodName}: options must be an object`);
	}
	const unsupported = Object.keys(options).filter((key) => !allowedKeys.includes(key));
	if (unsupported.length > 0) {
		throw new Error(
			`${methodName}: unsupported option(s): ${unsupported.join(', ')} (supported: ${allowedKeys.join(', ')})`
		);
	}
}

/**
 * Normalize a Playwright key chord (`'Control+c'`) or WebdriverIO-style key array
 * (`['Control', 'c']`) into a Playwright `keyboard.press` string.
 * @param {string | string[]} keys
 * @returns {string}
 */
export function normalizeKeys(keys) {
	if (typeof keys === 'string') {
		if (keys.length === 0) {
			throw new TypeError('browser.keys: key string must not be empty');
		}
		return keys;
	}
	if (Array.isArray(keys)) {
		if (keys.length === 0 || keys.some((k) => typeof k !== 'string' || k.length === 0)) {
			throw new TypeError('browser.keys: key array must contain non-empty strings');
		}
		return keys.join('+');
	}
	throw new TypeError(`browser.keys: expected string or string[], got ${typeof keys}`);
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {Page} value
 * @param {ElectronApplication} app
 */
export function setPage(value, app) {
	application = app;
	page = value;
	page.setDefaultTimeout(10000);
}

/**
 * @param {string} selector
 * @param {Page | Locator} [root]
 * @returns {DriverElement}
 */
export function $(selector, root = page) {
	const match = selector.match(/^(.+?)(\*?=)([^"\]]+)$/);
	const locator = match
		? root.locator(match[1]).filter({
				hasText:
					match[2] === '*=' ? match[3] : new RegExp('^\\s*' + escapeRegExp(match[3]) + '\\s*$')
			})
		: root.locator(selector);
	return {
		locator,
		$: (childSelector) => $(childSelector, locator),
		click: () => locator.click(),
		setValue: (value) => locator.fill(value),
		getValue: () => locator.inputValue(),
		isEnabled: () => locator.isEnabled(),
		isExisting: async () => (await locator.count()) > 0,
		isDisplayed: () => locator.isVisible(),
		getAttribute: (key) => locator.getAttribute(key),
		getText: () => locator.textContent(),
		waitForExist: (options) => {
			assertAllowedOptions('waitForExist', options, ['timeout', 'reverse']);
			return locator.waitFor({
				timeout: options?.timeout,
				state: options?.reverse ? 'detached' : 'attached'
			});
		},
		waitForDisplayed: (options) => {
			assertAllowedOptions('waitForDisplayed', options, ['timeout', 'reverse']);
			return locator.waitFor({
				timeout: options?.timeout,
				state: options?.reverse ? 'hidden' : 'visible'
			});
		},
		waitForClickable: (options) => {
			assertAllowedOptions('waitForClickable', options, ['timeout']);
			return locator.click({ timeout: options?.timeout, trial: true });
		}
	};
}

export const browser = {
	hide: () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()),
	/** @param {boolean} value */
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
	/**
	 * @param {() => boolean | Promise<boolean>} check
	 * @param {WaitUntilOptions} options
	 */
	async waitUntil(check, { timeout, timeoutMsg }) {
		const until = Date.now() + timeout;
		while (!(await check())) {
			if (Date.now() > until)
				throw new Error(timeoutMsg + '\n' + (await page.locator('body').innerText()));
			await delay(50);
		}
	},
	/** @param {string | string[]} keys */
	keys: (keys) => page.keyboard.press(normalizeKeys(keys)),
	pause: delay,
	refresh: () => page.reload(),
	/**
	 * @param {(...args: any[]) => any} fn
	 * @param {DriverElement} [element]
	 * @param {unknown} [value]
	 */
	execute: (fn, element, value) =>
		element ? element.locator.evaluate(fn, value) : page.evaluate(fn),
	/**
	 * @param {'pointer' | 'key'} type
	 * @returns {DriverActionBuilder}
	 */
	action(type) {
		/** @type {Array<() => Promise<void>>} */
		const steps = [];
		return {
			move({ origin, x, y }) {
				steps.push(async () => {
					const box = await origin.locator.boundingBox();
					if (!box) throw new Error('browser.action.move: element has no bounding box');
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
