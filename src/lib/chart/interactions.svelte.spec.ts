import { testDrawingEditing } from '#lib/components/chartFixtures.test-support.ts';
import type { MagnetMode } from '#lib/chart/magnet.ts';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import DrawingToolbar from '#lib/components/DrawingToolbar.svelte';
import { describe, expect, it, vi } from 'vitest';
import { ChartController } from '#lib/chart/controller.ts';
import { attachChartInteractions } from '#lib/chart/interactions.ts';
import { priceToY } from '#lib/chart/priceScale.ts';
import { indexToX } from '#lib/chart/timeScale.ts';

function slotX(controller: ChartController, index: number) {
	const state = controller.getRenderState();
	return indexToX(index, state.viewport, state.layout.plotWidth);
}
function scaleY(controller: ChartController, price: number) {
	const state = controller.getRenderState();
	return priceToY(
		price,
		state.priceScale.min,
		state.priceScale.max,
		state.layout.plotHeight,
		state.priceScale.mode
	);
}

describe('chart browser interaction adapter', () => {
	it('translates local pointer coordinates and applies cursor and capture effects', () => {
		const canvas = document.createElement('canvas');
		canvas.style.position = 'fixed';
		canvas.style.left = '40px';
		canvas.style.top = '50px';
		document.body.append(canvas);
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		controller.resize(1000, 600);
		const interact = vi.spyOn(controller, 'interact');
		const capture = vi.spyOn(canvas, 'setPointerCapture').mockImplementation(() => {});
		const release = vi.spyOn(canvas, 'releasePointerCapture').mockImplementation(() => {});
		vi.spyOn(canvas, 'hasPointerCapture').mockReturnValue(true);
		const detach = attachChartInteractions(canvas, controller, { keyboardTarget: null });
		try {
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 7,
					pointerType: 'mouse',
					button: 0,
					clientX: 140,
					clientY: 250
				})
			);
			expect(interact).toHaveBeenLastCalledWith(
				{
					type: 'pointerdown',
					pointerId: 7,
					pointerType: 'mouse',
					button: 0,
					x: 100,
					y: 200
				},
				expect.any(Function)
			);
			expect(capture).toHaveBeenCalledWith(7);
			expect(canvas.style.cursor).toBe('grabbing');
			canvas.dispatchEvent(
				new PointerEvent('pointercancel', { pointerId: 7, clientX: 150, clientY: 260 })
			);
			expect(interact).toHaveBeenLastCalledWith(
				{
					type: 'pointercancel',
					pointerId: 7,
					x: 110,
					y: 210
				},
				expect.any(Function)
			);
			expect(release).toHaveBeenCalledWith(7);
			expect(canvas.style.cursor).toBe('crosshair');
		} finally {
			detach();
			canvas.remove();
			vi.restoreAllMocks();
		}
	});
	it('forwards wheel units and modifiers, double-click, hover and leave, then removes listeners on detach', () => {
		const canvas = document.createElement('canvas');
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		const interact = vi.spyOn(controller, 'interact');
		const detach = attachChartInteractions(canvas, controller);
		try {
			const wheel = new WheelEvent('wheel', {
				clientX: 20,
				clientY: 30,
				deltaX: 2,
				deltaY: -3,
				deltaMode: 1,
				ctrlKey: true,
				cancelable: true
			});
			canvas.dispatchEvent(wheel);
			expect(interact).toHaveBeenLastCalledWith(
				{
					type: 'wheel',
					x: 20,
					y: 30,
					deltaX: 2,
					deltaY: -3,
					deltaMode: 1,
					ctrlKey: true
				},
				expect.any(Function)
			);
			expect(wheel.defaultPrevented).toBe(true);
			canvas.dispatchEvent(new MouseEvent('dblclick', { clientX: 20, clientY: 30 }));
			expect(interact).toHaveBeenLastCalledWith(
				{ type: 'dblclick', x: 20, y: 30 },
				expect.any(Function)
			);
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 2,
					pointerType: 'mouse',
					clientX: 30,
					clientY: 40
				})
			);
			expect(interact).toHaveBeenLastCalledWith(
				{
					type: 'pointermove',
					pointerId: 2,
					pointerType: 'mouse',
					x: 30,
					y: 40
				},
				expect.any(Function)
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', { pointerId: 2, clientX: 30, clientY: 40 })
			);
			expect(interact).toHaveBeenLastCalledWith(
				{ type: 'pointerup', pointerId: 2, x: 30, y: 40 },
				expect.any(Function)
			);
			canvas.dispatchEvent(new PointerEvent('pointerleave'));
			expect(interact).toHaveBeenLastCalledWith({ type: 'pointerleave' }, expect.any(Function));
			detach();
			expect(interact).toHaveBeenLastCalledWith({ type: 'detach' }, expect.any(Function));
			interact.mockClear();
			canvas.dispatchEvent(wheel);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
			expect(interact).not.toHaveBeenCalled();
		} finally {
			detach();
			vi.restoreAllMocks();
		}
	});

	it('keeps shortcut suppression at the browser boundary and prevents defaults only for handled keys', () => {
		const canvas = document.createElement('canvas');
		const controller = new ChartController(testDrawingEditing({ instrument: '' }));
		const interact = vi.spyOn(controller, 'interact');
		const detach = attachChartInteractions(canvas, controller);
		const input = document.createElement('input');
		const overlay = document.createElement('div');
		overlay.dataset.suppressChartShortcuts = 'true';
		const child = document.createElement('button');
		overlay.append(child);
		document.body.append(input, overlay);
		try {
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			child.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
			for (const modifier of ['metaKey', 'ctrlKey', 'altKey'])
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', [modifier]: true }));
			const prevented = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
			prevented.preventDefault();
			window.dispatchEvent(prevented);
			expect(interact).not.toHaveBeenCalled();
			overlay.setAttribute('role', 'dialog');
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
			expect(interact).not.toHaveBeenCalled();
			overlay.remove();
			const handled = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
			window.dispatchEvent(handled);
			expect(interact).toHaveBeenLastCalledWith(
				{ type: 'keydown', key: 'ArrowLeft' },
				expect.any(Function)
			);
			expect(handled.defaultPrevented).toBe(true);
			const ignored = new KeyboardEvent('keydown', { key: 'x', cancelable: true });
			window.dispatchEvent(ignored);
			expect(ignored.defaultPrevented).toBe(false);
		} finally {
			detach();
			input.remove();
			overlay.remove();
			vi.restoreAllMocks();
		}
	});
});

describe('Magnet Mode keyboard preview', () => {
	it('inverts snapping with stationary Ctrl, including during a drag, without changing preferences', () => {
		const canvas = document.createElement('canvas');
		document.body.append(canvas);
		const editing = testDrawingEditing({ instrument: '' });
		const controller = new ChartController(editing);
		controller.resize(1000, 600);
		controller.setCandles([
			{
				openTime: 1704067200,
				open: 100,
				high: 120,
				low: 80,
				close: 110,
				volume: 1,
				isClosed: false
			}
		]);
		editing.setActiveTool('ray');
		controller.setMagnetMode({ enabled: false, strength: 'strong' });
		const detach = attachChartInteractions(canvas, controller);
		const x = slotX(controller, 0),
			y = scaleY(controller, 120) + 30;
		const pointer = (type: string, px = x, py = y) =>
			canvas.dispatchEvent(
				new PointerEvent(type, {
					pointerId: 1,
					pointerType: 'mouse',
					button: 0,
					clientX: px,
					clientY: py
				})
			);
		try {
			pointer('pointermove');
			const input = document.createElement('input');
			document.body.append(input);
			input.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true })
			);
			expect(controller.getRenderState().magnetTarget).toBeNull();
			input.remove();
			const dialog = document.createElement('div');
			dialog.setAttribute('role', 'dialog');
			dialog.dataset.suppressChartShortcuts = 'true';
			document.body.append(dialog);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
			expect(controller.getRenderState().magnetTarget).toBeNull();
			dialog.remove();
			expect(controller.getRenderState().magnetTarget).toBeNull();
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
			expect(controller.getRenderState().magnetTarget?.price).toBe(120);
			pointer('pointerdown');
			pointer('pointermove', x, scaleY(controller, 80) - 25);
			expect(controller.getRenderState().draftDrawing?.points[1].price).toBe(80);
			window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
			expect(controller.getRenderState().magnetTarget).toBeNull();
			expect(controller.getRenderState().draftDrawing?.points[1].price).not.toBe(80);
			controller.setMagnetMode({ enabled: true, strength: 'strong' });
			expect(controller.getRenderState().magnetTarget?.price).toBe(80);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }));
			expect(controller.getRenderState().magnetTarget).toBeNull();
			window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
			expect(controller.getRenderState().magnetTarget?.price).toBe(80);
			pointer('pointercancel');
			expect(controller.getRenderState().magnetTarget).toBeNull();
		} finally {
			detach();
			canvas.remove();
		}
	});
});

describe('Magnet Mode toolbar focus', () => {
	it('responds to stationary Ctrl after clicking the Magnet Mode button and hovering the chart', async () => {
		const canvas = document.createElement('canvas');
		document.body.append(canvas);
		const editing = testDrawingEditing({ instrument: '' });
		const controller = new ChartController(editing);
		controller.resize(1000, 600);
		controller.setCandles([
			{ openTime: 1704067200, open: 100, high: 120, low: 80, close: 110, volume: 1, isClosed: true }
		]);
		editing.setActiveTool('ray');
		const detach = attachChartInteractions(canvas, controller);
		const view = await render(DrawingToolbar, {
			props: {
				activeTool: 'ray',
				onSelect: () => {},
				magnetMode: { enabled: false, strength: 'strong' },
				onMagnetModeChange: (mode: MagnetMode) => controller.setMagnetMode(mode)
			}
		});
		try {
			await page.getByRole('button', { name: 'Magnet Mode', exact: true }).click();
			expect(document.activeElement?.getAttribute('aria-label')).toBe('Magnet Mode');
			const rect = canvas.getBoundingClientRect();
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 1,
					pointerType: 'mouse',
					clientX: rect.left + slotX(controller, 0),
					clientY: rect.top + scaleY(controller, 120) + 10
				})
			);
			expect(controller.getRenderState().magnetTarget?.price).toBe(120);
			await userEvent.keyboard('{Control>}');
			expect(controller.getRenderState().magnetTarget).toBeNull();
			await userEvent.keyboard('{/Control}');
			expect(controller.getRenderState().magnetTarget?.price).toBe(120);
		} finally {
			await userEvent.keyboard('{/Control}');
			await view.unmount();
			detach();
			canvas.remove();
		}
	});
});
