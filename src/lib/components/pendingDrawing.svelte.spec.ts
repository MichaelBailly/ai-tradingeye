import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testIndicatorSettings } from './chartFixtures.test-support.ts';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { ChartController } from '#lib/chart/controller.ts';
import { priceToY } from '#lib/chart/priceScale.ts';
import { indexToX } from '#lib/chart/timeScale.ts';
import { createDrawingEditing } from '#lib/drawings/editing.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE
} from '#lib/types/drawings.ts';
import type { Drawing, UpdateDrawingInput } from '#lib/types/drawings.ts';
import CandlestickChart from './CandlestickChart.svelte';

const candles = Array.from({ length: 40 }, (_, i) => ({
	openTime: 1704067200 + i * 86400,
	open: 42000,
	high: 46000,
	low: 41000,
	close: 44000,
	volume: 100,
	isClosed: true
}));
async function paint() {
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);
}
function setup() {
	let finish!: (drawing: Drawing) => void;
	let initial!: Drawing;
	const deletions: string[] = [];
	const updates: { id: string; patch: UpdateDrawingInput }[] = [];
	const editing = createDrawingEditing({
		instrument: 'KRAKEN:BTC/USD',
		storage: null,
		persistence: {
			create: (input) => {
				initial = { locked: false, ...input, id: 'saved', createdAt: 1, updatedAt: 1 };
				return new Promise<Drawing>((resolve) => {
					finish = resolve;
				});
			},
			update: (id, patch) => {
				updates.push({ id, patch });
				return Promise.resolve();
			},
			delete: (id) => {
				deletions.push(id);
				return Promise.resolve();
			}
		}
	});
	const controller = new ChartController(controllerEditing({ instrument: '' }));
	const host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.append(host);
	return { editing, controller, host, updates, deletions, complete: () => finish(initial) };
}

it.each(['rectangle', 'fibonacci_retracement'] as const)(
	'keeps pending %s pointer edits active across saved identity replacement',
	async (type) => {
		const { editing, controller, host, updates, complete } = setup();
		editing.setActiveTool(type);
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				candles,
				editing,
				controller,
				indicatorSettings: testIndicatorSettings()
			}
		});
		try {
			await paint();
			const canvas = host.querySelector('canvas')!;
			const bounds = canvas.getBoundingClientRect();
			const pointer = (kind: string, x: number, y: number) =>
				canvas.dispatchEvent(
					new PointerEvent(kind, {
						pointerId: 1,
						button: 0,
						clientX: bounds.left + x,
						clientY: bounds.top + y,
						bubbles: true
					})
				);
			const state = controller.getRenderState();
			const x1 = indexToX(26, state.viewport, state.layout.plotWidth),
				x2 = indexToX(34, state.viewport, state.layout.plotWidth);
			pointer('pointerdown', x1, 150);
			pointer('pointerup', x1, 150);
			pointer('pointermove', x2, 300);
			pointer('pointerdown', x2, 300);
			pointer('pointerup', x2, 300);
			await paint();
			const id = get(editing).drawings[0].id;
			// Select at the first anchor, then resize that anchor before creation completes.
			pointer('pointerdown', x1, 150);
			pointer('pointerup', x1, 150);
			await paint();
			expect(controller.getRenderState().selectedDrawingId).toBe(id);
			pointer('pointerdown', x1, 150);
			pointer('pointermove', x1 + 20, 170);
			pointer('pointerup', x1 + 20, 170);
			await paint();
			const resized = get(editing).drawings[0].points;
			expect(updates).toEqual([]);
			const geom = controller.getDrawingGeometry(id)!;
			// A selected Rectangle body or Fibonacci level can be moved.
			const moveX = (geom.left + geom.right) / 2;
			const moveState = controller.getRenderState();
			const moveY =
				type === 'rectangle'
					? (geom.top + geom.bottom) / 2
					: priceToY(
							resized[1]!.price,
							moveState.priceScale.min,
							moveState.priceScale.max,
							moveState.layout.plotHeight,
							moveState.priceScale.mode
						);
			pointer('pointerdown', moveX, moveY);
			pointer('pointermove', moveX + 20, moveY + 10);
			const duringDrag = controller.getRenderState().drawings[0].points;
			complete();
			await paint();
			expect(controller.getRenderState().selectedDrawingId).toBe('saved');
			expect(controller.getRenderState().drawings[0].points).toEqual(duringDrag);
			pointer('pointermove', moveX + 40, moveY + 20);
			pointer('pointerup', moveX + 40, moveY + 20);
			await paint();
			expect(updates.length).toBeGreaterThanOrEqual(2);
			expect(updates.every((update) => update.id === 'saved')).toBe(true);
			expect(get(editing).drawings[0].points).not.toEqual(resized);
		} finally {
			await mounted.unmount();
			host.remove();
		}
	}
);

it.each(['rectangle', 'fibonacci_retracement'] as const)(
	'retains pending %s settings, coordinate draft and focus after creation',
	async (type) => {
		const { editing, controller, host, updates, complete } = setup();
		const mounted = await render(CandlestickChart, {
			target: host,
			props: {
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				candles,
				editing,
				controller,
				indicatorSettings: testIndicatorSettings()
			}
		});
		try {
			const creating = editing.create({
				points: [
					{ time: candles[26].openTime, price: 45000 },
					{ time: candles[34].openTime, price: 43000 }
				],
				...(type === 'rectangle'
					? { type, style: { ...DEFAULT_RECTANGLE_STYLE } }
					: { type, style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE) })
			});
			const id = get(editing).drawings[0].id;
			editing.select(id);
			await paint();
			const settingsButton = host.querySelector<HTMLButtonElement>(
				type === 'rectangle'
					? '[data-testid="toolbar-settings-btn"]'
					: '[aria-label="Fibonacci Retracement Settings"]'
			)!;
			settingsButton.click();
			await paint();
			const modal = host.querySelector<HTMLElement>('[role="dialog"]')!;
			if (type === 'rectangle') {
				modal.querySelector<HTMLButtonElement>('[data-testid="settings-border-width-3"]')!.click();
			} else {
				const widthButtons = Array.from(
					modal.querySelectorAll<HTMLButtonElement>(
						'[role="group"][aria-label="Line width"] button'
					)
				);
				widthButtons.find((btn) => btn.textContent?.trim() === '3px')!.click();
				modal
					.querySelector<HTMLButtonElement>('#fibonacci-settings-title-tab-coordinates')!
					.click();
				await paint();
			}
			const price = modal.querySelector<HTMLInputElement>(
				type === 'rectangle' ? '[data-testid="settings-price-1"]' : '[aria-label="Point 1 price"]'
			)!;
			price.focus();
			price.value = '44999.99';
			price.dispatchEvent(new Event('input', { bubbles: true }));
			expect(updates).toEqual([]);
			complete();
			await creating;
			await paint();
			expect(get(editing)).toMatchObject({
				selectedDrawingId: 'saved',
				settingsDrawingId: 'saved'
			});
			expect(host.querySelector('[role="dialog"]')).toBe(modal);
			expect(price.value).toBe('44999.99');
			expect(document.activeElement).toBe(price);
			const style = get(editing).drawings[0].style;
			expect('borderWidth' in style ? style.borderWidth : style.lineWidth).toBe(3);
			editing.closeSettings();
			await paint();
			expect(updates.at(-1)).toMatchObject({ id: 'saved', patch: { style } });
		} finally {
			await mounted.unmount();
			host.remove();
		}
	}
);

it.each([
	['rectangle', 'keyboard'],
	['rectangle', 'toolbar'],
	['fibonacci_retracement', 'keyboard'],
	['fibonacci_retracement', 'toolbar']
] as const)('discards unsent style through %s %s deletion', async (type, method) => {
	const { editing, controller, host, updates, deletions, complete } = setup();
	const mounted = await render(CandlestickChart, {
		target: host,
		props: {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles,
			editing,
			controller,
			indicatorSettings: testIndicatorSettings()
		}
	});
	try {
		const creating = editing.create({
			points: [
				{ time: candles[26].openTime, price: 45000 },
				{ time: candles[34].openTime, price: 43000 }
			],
			...(type === 'rectangle'
				? { type, style: { ...DEFAULT_RECTANGLE_STYLE } }
				: { type, style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE) })
		});
		complete();
		await creating;
		editing.select('saved');
		await paint();
		const drawing = get(editing).drawings[0];
		// Freeze only debounce timers; keep animation frames available for rendering.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		editing.previewStyle(
			'saved',
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 }
		);
		if (method === 'keyboard')
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
		else
			host
				.querySelector<HTMLButtonElement>(
					type === 'rectangle'
						? '[data-testid="toolbar-delete-btn"]'
						: '[aria-label="Delete Fibonacci Retracement"]'
				)!
				.click();
		await paint();
		expect(get(editing)).toMatchObject({ drawings: [], selectedDrawingId: null });
		expect(controller.getRenderState().selectedDrawingId).toBeNull();
		await vi.advanceTimersByTimeAsync(150);
		expect(updates).toEqual([]);
		expect(deletions).toEqual(['saved']);
	} finally {
		vi.useRealTimers();
		await mounted.unmount();
		host.remove();
	}
});

it('resets settings and selection across Pair transitions while retaining edited Drawings and same-Pair Timeframes', async () => {
	const { editing, controller, host, complete } = setup();
	const mounted = await render(CandlestickChart, {
		target: host,
		props: {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles,
			editing,
			controller,
			indicatorSettings: testIndicatorSettings()
		}
	});
	try {
		const creating = editing.create({
			type: 'rectangle',
			points: [
				{ time: candles[26].openTime, price: 45000 },
				{ time: candles[34].openTime, price: 43000 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE }
		});
		complete();
		await creating;
		editing.select('saved');
		editing.openSettings('saved');
		await paint();
		expect(host.querySelector('[role="dialog"]')).toBeTruthy();
		const points: Drawing['points'] = [
			{ time: candles[25].openTime, price: 45500 },
			{ time: candles[33].openTime, price: 43500 }
		];
		await editing.commitPoints('saved', points);
		await mounted.rerender({ timeframe: '4H' });
		await paint();
		expect(controller.getRenderState().selectedDrawingId).toBe('saved');
		expect(host.querySelector('[role="dialog"]')).toBeTruthy();
		await editing.loadInstrument('KRAKEN:ETH/USD');
		await mounted.rerender({ instrument: 'KRAKEN:ETH/USD' });
		await paint();
		expect(controller.getRenderState().selectedDrawingId).toBeNull();
		expect(host.querySelector('[role="dialog"]')).toBeNull();
		expect(controller.getRenderState().drawings).toEqual([]);
		await editing.loadInstrument('KRAKEN:BTC/USD');
		await mounted.rerender({ instrument: 'KRAKEN:BTC/USD' });
		await paint();
		expect(controller.getRenderState().drawings[0].points).toEqual(points);
		expect(controller.getRenderState().selectedDrawingId).toBeNull();
		expect(host.querySelector('[role="dialog"]')).toBeNull();
	} finally {
		await mounted.unmount();
		host.remove();
	}
});
