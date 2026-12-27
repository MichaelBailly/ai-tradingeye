import {
	testDrawingEditing as controllerEditing,
	testIndicatorSettings
} from './chartFixtures.test-support.ts';
import '../../routes/layout.css';
import { page } from 'vitest/browser';
import { it, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ChartController } from '#lib/chart/controller.ts';
import { createDrawingEditing } from '#lib/drawings/editing.ts';
import {
	DRAWING_TYPES,
	type DrawingType,
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_HORIZONTAL_LINE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import CandlestickChart from './CandlestickChart.svelte';
import RectangleFloatingToolbar from './RectangleFloatingToolbar.svelte';

function expectIndependentControlScroll(controls: Element, actions: HTMLButtonElement[]) {
	const positions = actions.map((button) => button.getBoundingClientRect().left);
	controls.scrollLeft = controls.scrollWidth;
	expect(controls.scrollLeft).toBeGreaterThan(0);
	expect(actions.map((button) => button.getBoundingClientRect().left)).toEqual(positions);
}

it.each(DRAWING_TYPES)(
	'enforces the %s floating toolbar contract across wide and narrow plots',
	async (type) => {
		const host = document.createElement('div');
		host.style.cssText = 'width:1000px;height:700px';
		document.body.appendChild(host);
		const candles = Array.from({ length: 40 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 100,
			high: 120,
			low: 80,
			close: 110,
			volume: 100,
			isClosed: true
		}));
		const base = {
			id: 'drawing',
			instrument: 'KRAKEN:BTC/USD',
			locked: false,
			createdAt: 1,
			updatedAt: 1
		};
		const twoPoints = [
			{ time: candles[20].openTime, price: 115 },
			{ time: candles[30].openTime, price: 90 }
		] as [Drawing['points'][0], Drawing['points'][0]];
		const drawings = {
			rectangle: {
				...base,
				type: 'rectangle',
				points: twoPoints,
				style: { ...DEFAULT_RECTANGLE_STYLE }
			},
			ray: { ...base, type: 'ray', points: twoPoints, style: { ...DEFAULT_RAY_STYLE } },
			horizontal_line: {
				...base,
				type: 'horizontal_line',
				points: [{ time: candles[20].openTime, price: 115 }],
				style: { ...DEFAULT_HORIZONTAL_LINE_STYLE }
			},
			fibonacci_retracement: {
				...base,
				type: 'fibonacci_retracement',
				points: twoPoints,
				style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE)
			}
		} satisfies { [T in DrawingType]: Extract<Drawing, { type: T }> };
		const editing = createDrawingEditing({
			instrument: base.instrument,
			drawings: [drawings[type]],
			storage: null,
			persistence: { create: async () => {}, update: async () => {}, delete: async () => {} }
		});
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: base.instrument,
					timeframe: '1D',
					candles,
					editing,
					controller,
					indicatorSettings: testIndicatorSettings()
				}
			});
			editing.select(base.id);
			const settings = page.getByTestId('toolbar-settings-btn');
			await expect.element(settings).toBeVisible();
			const toolbar = settings.element().closest('[role="toolbar"]')!;
			const actions = Array.from(toolbar.querySelectorAll('button')).filter(
				(button) => !button.closest('[data-testid="drawing-specific-controls"]')
			);
			expect(actions).toHaveLength(3);
			expect(actions[1].getAttribute('aria-pressed')).toBe('false');

			const wideWidth = toolbar.getBoundingClientRect().width;
			host.style.width = '260px';
			await expect.poll(() => toolbar.getBoundingClientRect().width).toBeLessThanOrEqual(184);
			expect(toolbar.scrollWidth).toBe(toolbar.clientWidth);
			const controls = toolbar.querySelector<HTMLElement>(
				'[data-testid="drawing-specific-controls"]'
			);
			if (controls) expectIndependentControlScroll(controls, actions);

			host.style.width = '1000px';
			await expect.poll(() => toolbar.getBoundingClientRect().width).toBe(wideWidth);
			expect(actions.map((button) => button.closest('[title]')?.getAttribute('title'))).toEqual([
				'Settings',
				'Lock Drawing',
				'Delete'
			]);
			for (const button of actions) {
				expect(button.textContent?.trim()).toBe('');
				expect(button.getAttribute('aria-label')).toBeTruthy();
				expect(button.getBoundingClientRect()).toMatchObject({ width: 28, height: 28 });
				expect(button.querySelector('svg')?.getBoundingClientRect()).toMatchObject({
					width: 16,
					height: 16
				});
			}
			if (type === 'fibonacci_retracement') {
				const extend = toolbar.querySelector('button')!;
				expect(extend.textContent?.trim()).toBe('Extend Right');
				expect(extend.querySelector('svg')).toBeNull();
				expect(extend.offsetHeight).toBe(28);
			}

			await page.getByRole('button', { name: 'Lock Drawing', exact: true }).click();
			await expect
				.element(page.getByRole('button', { name: 'Unlock Drawing', exact: true }))
				.toBeEnabled();
			expect(actions[1].getAttribute('aria-pressed')).toBe('true');
			expect(actions[1].closest('[title]')?.getAttribute('title')).toBe('Unlock Drawing');
			await expect.element(page.getByRole('button', { name: /^Delete / })).toBeDisabled();
		} finally {
			editing.dispose();
			host.remove();
		}
	}
);

it('scrolls Rectangle properties independently of the common actions on narrow plots', async () => {
	await render(RectangleFloatingToolbar, {
		props: {
			drawing: {
				id: 'rect',
				type: 'rectangle',
				instrument: 'KRAKEN:BTC/USD',
				locked: false,
				points: [
					{ time: 1, price: 2 },
					{ time: 2, price: 1 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE },
				createdAt: 1,
				updatedAt: 1
			},
			geometry: { left: 10, right: 110, top: 100, bottom: 200, width: 100, height: 100 },
			plotWidth: 220,
			plotHeight: 300,
			locked: true,
			lockAllDrawings: true,
			onPreviewStyle: () => {},
			onCommitStyle: () => {},
			onDelete: () => {}
		}
	});
	const controls = page.getByTestId('drawing-specific-controls').element();
	const toolbar = page.getByTestId('rectangle-floating-toolbar').element();
	const actions = Array.from(toolbar.querySelectorAll('button')).slice(-3);
	expect(actions[1].disabled).toBe(true);
	expect(actions[1].closest('[title]')?.getAttribute('title')).toContain('Lock All Drawings');
	expect(controls.scrollWidth).toBeGreaterThan(controls.clientWidth);
	expectIndependentControlScroll(controls, actions);
	expect(toolbar.scrollWidth).toBe(toolbar.clientWidth);
	expect(toolbar.getBoundingClientRect().width).toBeLessThanOrEqual(220);
});
