import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testIndicatorSettings } from './chartFixtures.test-support.ts';
import '../../routes/layout.css';
import type { DrawingStyleByType } from '#lib/types/drawingTemplates.ts';
import { page } from 'vitest/browser';
import { it, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { ChartController } from '#lib/chart/controller.ts';
import { createDrawingEditing } from '#lib/drawings/editing.ts';
import {
	DRAWING_TYPES,
	type DrawingType,
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import RectangleFloatingToolbar from './RectangleFloatingToolbar.svelte';
import CandlestickChart from './CandlestickChart.svelte';

it.each(DRAWING_TYPES)(
	'enforces the %s toolbar contract and permits inline unlock and template saving',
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
			points: [
				{ time: candles[20].openTime, price: 115 },
				{ time: candles[30].openTime, price: 90 }
			] as Drawing['points'],
			createdAt: 1,
			updatedAt: 1
		};
		const drawings = {
			rectangle: { ...base, type: 'rectangle', style: { ...DEFAULT_RECTANGLE_STYLE } },
			ray: { ...base, type: 'ray', style: { ...DEFAULT_RAY_STYLE } },
			fibonacci_retracement: {
				...base,
				type: 'fibonacci_retracement',
				style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE)
			}
		} satisfies { [T in DrawingType]: Extract<Drawing, { type: T }> };
		const drawing = drawings[type];
		const editing = createDrawingEditing({
			instrument: base.instrument,
			drawings: [drawing],
			storage: null,
			persistence: { create: async () => {}, update: async () => {}, delete: async () => {} }
		});
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		let savedName = '';
		try {
			await render(CandlestickChart, {
				target: host,
				props: {
					instrument: base.instrument,
					timeframe: '1D',
					candles,
					editing,
					controller,
					templateCollection: {
						list: (t) =>
							Promise.resolve([
								{
									id: 'existing',
									type: t,
									name: 'Existing',
									style: structuredClone(drawing.style) as DrawingStyleByType[typeof t],
									createdAt: 1,
									updatedAt: 1,
									revision: 1
								}
							]),
						create: (t, n, s) => {
							savedName = n;
							return Promise.resolve({
								id: 'template',
								type: t,
								name: n,
								style: s,
								createdAt: 1,
								updatedAt: 1,
								revision: 1
							});
						},
						rename: () => {
							return Promise.reject(new Error('unused'));
						},
						overwrite: () => {
							return Promise.reject(new Error('unused'));
						},
						delete: async () => {}
					},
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
			if (controls) {
				const positions = actions.map((button) => button.getBoundingClientRect().left);
				controls.scrollLeft = controls.scrollWidth;
				expect(controls.scrollLeft).toBeGreaterThan(0);
				expect(actions.map((button) => button.getBoundingClientRect().left)).toEqual(positions);
			}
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
			const canvas = host.querySelector('canvas')!;
			const bounds = canvas.getBoundingClientRect();
			const geometry = controller.getDrawingGeometry(base.id)!;
			const x = geometry.left,
				y =
					type === 'rectangle'
						? geometry.top + geometry.height / 2
						: controller.priceToY(drawing.points[0].price);
			const pointer = (kind: string, px: number, py: number) =>
				canvas.dispatchEvent(
					new PointerEvent(kind, {
						pointerId: 1,
						pointerType: 'mouse',
						button: 0,
						clientX: bounds.left + px,
						clientY: bounds.top + py,
						bubbles: true
					})
				);
			editing.select(null);
			pointer('pointerdown', x, y);
			pointer('pointerup', x, y);
			expect(get(editing).selectedDrawingId).toBe(base.id);
			const viewport = controller.getRenderState().viewport;
			pointer('pointerdown', x, y);
			pointer('pointermove', x + 40, y + 10);
			pointer('pointerup', x + 40, y + 10);
			expect(controller.getRenderState().viewport).not.toEqual(viewport);
			expect(get(editing).drawings[0].points).toEqual(drawing.points);
			for (const key of ['Delete', 'Backspace'])
				window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			expect(get(editing).selectedDrawingId).toBe(base.id);
			editing.openSettings(base.id);
			await expect.element(page.getByText('Drawing locked — read-only')).toBeVisible();
			await expect.element(page.getByRole('button', { name: 'Reset defaults' })).toBeDisabled();
			if (type === 'fibonacci_retracement')
				await page.getByRole('tab', { name: 'Coordinates' }).click();
			await expect.element(page.getByRole('button', { name: 'Apply Coordinates' })).toBeDisabled();
			await expect
				.element(page.getByRole('button', { name: 'Apply template', exact: true }))
				.toBeDisabled();
			await expect
				.element(page.getByRole('button', { name: 'Save as template', exact: true }))
				.toBeEnabled();
			await page
				.getByRole('textbox', { name: 'Drawing Template name', exact: true })
				.fill('Locked reference');
			await page.getByRole('button', { name: 'Save as template', exact: true }).click();
			expect(savedName).toBe('Locked reference');
			await page.getByRole('button', { name: 'Unlock Drawing', exact: true }).last().click();
			await expect.element(page.getByRole('button', { name: 'Reset defaults' })).toBeEnabled();
			expect(get(editing).drawings[0].locked).toBe(false);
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
	const positions = actions.map((button) => button.getBoundingClientRect().left);
	controls.scrollLeft = controls.scrollWidth;
	expect(controls.scrollLeft).toBeGreaterThan(0);
	expect(actions.map((button) => button.getBoundingClientRect().left)).toEqual(positions);
	expect(toolbar.scrollWidth).toBe(toolbar.clientWidth);
	expect(toolbar.getBoundingClientRect().width).toBeLessThanOrEqual(220);
});
