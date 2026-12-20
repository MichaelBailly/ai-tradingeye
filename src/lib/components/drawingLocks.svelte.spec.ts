import { page } from 'vitest/browser';
import { it, expect } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { ChartController } from '#lib/chart/controller.ts';
import { createDrawingEditing } from '#lib/drawings/editing.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import CandlestickChart from './CandlestickChart.svelte';

it.each(['rectangle', 'ray', 'fibonacci_retracement'] as const)(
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
			points: [
				{ time: candles[20].openTime, price: 115 },
				{ time: candles[30].openTime, price: 90 }
			] as Drawing['points'],
			createdAt: 1,
			updatedAt: 1
		};
		const drawing: Drawing =
			type === 'rectangle'
				? { ...base, type, style: { ...DEFAULT_RECTANGLE_STYLE } }
				: type === 'ray'
					? { ...base, type, style: { ...DEFAULT_RAY_STYLE } }
					: { ...base, type, style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE) };
		const editing = createDrawingEditing({
			instrument: base.instrument,
			drawings: [drawing],
			storage: null,
			persistence: { create: async () => {}, update: async () => {}, delete: async () => {} }
		});
		const controller = new ChartController();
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
						list: async () => [],
						create: async (t, n, s) => ({
							id: 'template',
							type: t,
							name: n,
							style: s,
							createdAt: 1,
							updatedAt: 1,
							revision: 1
						}),
						rename: async () => {
							throw Error('unused');
						},
						overwrite: async () => {
							throw Error('unused');
						},
						delete: async () => {}
					}
				}
			});
			editing.select(base.id);
			await page.getByRole('button', { name: 'Lock Drawing', exact: true }).click();
			await expect
				.element(page.getByRole('button', { name: 'Unlock Drawing', exact: true }))
				.toBeEnabled();
			await expect.element(page.getByRole('button', { name: /^Delete / })).toBeDisabled();
			editing.openSettings(base.id);
			await expect.element(page.getByText('Drawing locked — read-only')).toBeVisible();
			await expect.element(page.getByRole('button', { name: 'Reset defaults' })).toBeDisabled();
			await expect.element(page.getByRole('button', { name: 'Apply Coordinates' })).toBeDisabled();
			await expect
				.element(page.getByRole('button', { name: 'Apply template', exact: true }))
				.toBeDisabled();
			await expect
				.element(page.getByRole('button', { name: 'Save as template', exact: true }))
				.toBeEnabled();
			await page.getByRole('button', { name: 'Unlock Drawing', exact: true }).last().click();
			await expect.element(page.getByRole('button', { name: 'Reset defaults' })).toBeEnabled();
			expect(get(editing).drawings[0].locked).toBe(false);
		} finally {
			editing.dispose();
			host.remove();
		}
	}
);
