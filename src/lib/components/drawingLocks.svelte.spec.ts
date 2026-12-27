import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testIndicatorSettings } from './chartFixtures.test-support.ts';
import '../../routes/layout.css';
import type { DrawingStyleByType } from '#lib/types/drawingTemplates.ts';
import { page } from 'vitest/browser';
import { it, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { ChartController } from '#lib/chart/controller.ts';
import { priceToY } from '#lib/chart/priceScale.ts';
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

it.each(DRAWING_TYPES)(
	'locks %s controls and permits inline unlock and template saving',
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
			await page.getByRole('button', { name: 'Lock Drawing', exact: true }).click();
			await expect
				.element(page.getByRole('button', { name: 'Unlock Drawing', exact: true }))
				.toBeEnabled();
			await expect.element(page.getByRole('button', { name: /^Delete / })).toBeDisabled();
			const canvas = host.querySelector('canvas')!;
			const bounds = canvas.getBoundingClientRect();
			const geometry = controller.getDrawingGeometry(base.id)!;
			const state = controller.getRenderState();
			const x = geometry.left,
				y =
					type === 'rectangle'
						? geometry.top + geometry.height / 2
						: priceToY(
								drawing.points[0].price,
								state.priceScale.min,
								state.priceScale.max,
								state.layout.plotHeight,
								state.priceScale.mode
							);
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
