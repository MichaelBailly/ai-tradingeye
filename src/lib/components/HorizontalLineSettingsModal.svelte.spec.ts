import { testDrawingEditing, testIndicatorSettings } from './chartFixtures.test-support.ts';
import '../../routes/layout.css';
import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { get } from 'svelte/store';
import { ChartController } from '#lib/chart/controller.ts';
import { scaleY, slotX } from '#lib/chart/chart.test-support.ts';
import {
	DEFAULT_HORIZONTAL_LINE_STYLE,
	type DrawingTool,
	type HorizontalLineDrawing
} from '#lib/types/drawings.ts';
import type { DrawingStyleByType, DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import HorizontalLineSettingsModal from './HorizontalLineSettingsModal.svelte';
import CandlestickChart from './CandlestickChart.svelte';
import DrawingToolbar from './DrawingToolbar.svelte';

function makeHorizontalLine(overrides: Partial<HorizontalLineDrawing> = {}): HorizontalLineDrawing {
	return {
		locked: false,
		id: 'hl-1',
		instrument: 'KRAKEN:BTC/USD',
		type: 'horizontal_line',
		points: [{ time: 1704067200, price: 250.5 }],
		style: { ...DEFAULT_HORIZONTAL_LINE_STYLE },
		createdAt: 1,
		updatedAt: 1,
		...overrides
	};
}

describe('HorizontalLineSettingsModal', () => {
	it('validates and commits Price-only Coordinates without exposing timestamp inputs', async () => {
		const onCommitPoints = vi.fn();
		const drawing = makeHorizontalLine();
		await render(HorizontalLineSettingsModal, {
			props: {
				drawing,
				priceDecimals: 2,
				onPreviewStyle: vi.fn(),
				onCommitStyle: vi.fn(),
				onApplyTemplate: vi.fn(),
				onCommitPoints,
				onClose: vi.fn()
			}
		});

		const modal = page.getByTestId('horizontal-line-settings-modal');
		await expect.element(modal).toBeVisible();
		expect(modal.element().querySelector('[data-testid="settings-time-1"]')).toBeNull();
		expect(modal.element().querySelector('[data-testid="settings-price-2"]')).toBeNull();

		const priceInput = page.getByTestId('settings-price-1');
		const applyBtn = page.getByTestId('settings-apply-coordinates');
		await expect.element(priceInput).toHaveValue('250.5');
		await expect.element(applyBtn).toBeDisabled();

		// Reject empty and non-numeric prices
		await priceInput.fill('');
		await applyBtn.click();
		await expect
			.element(page.getByTestId('settings-coordinates-error'))
			.toHaveTextContent('Price is required.');
		expect(onCommitPoints).not.toHaveBeenCalled();

		await priceInput.fill('abc');
		await applyBtn.click();
		await expect
			.element(page.getByTestId('settings-coordinates-error'))
			.toHaveTextContent('Price must be a valid number.');
		expect(onCommitPoints).not.toHaveBeenCalled();

		// Zero, negative, and positive prices commit and preserve original stored timestamp
		await priceInput.fill('0');
		await applyBtn.click();
		expect(onCommitPoints).toHaveBeenCalledWith([{ time: 1704067200, price: 0 }]);

		await priceInput.fill('-12.5');
		await applyBtn.click();
		expect(onCommitPoints).toHaveBeenCalledWith([{ time: 1704067200, price: -12.5 }]);

		await priceInput.fill('312.75');
		await applyBtn.click();
		expect(onCommitPoints).toHaveBeenCalledWith([{ time: 1704067200, price: 312.75 }]);
	});

	it('toggles showPriceLabel, resets style defaults, supports templates, and respects locked state', async () => {
		const onCommitStyle = vi.fn();
		const onApplyTemplate = vi.fn();
		const onToggleLock = vi.fn();
		const template: DrawingTemplate<'horizontal_line'> = {
			id: 'tpl-1',
			type: 'horizontal_line',
			name: 'Key Support',
			style: {
				color: '#26a69a',
				opacity: 0.8,
				lineWidth: 3,
				lineStyle: 'dashed',
				showPriceLabel: false
			},
			createdAt: 1,
			updatedAt: 1,
			revision: 1
		};
		const drawing = makeHorizontalLine({
			style: {
				color: '#ef5350',
				opacity: 0.5,
				lineWidth: 2,
				lineStyle: 'dotted',
				showPriceLabel: true
			}
		});
		const mounted = await render(HorizontalLineSettingsModal, {
			props: {
				drawing,
				locked: false,
				onToggleLock,
				onPreviewStyle: vi.fn(),
				onCommitStyle,
				onApplyTemplate,
				onCommitPoints: vi.fn(),
				onClose: vi.fn(),
				templateCollection: {
					list: (t) =>
						Promise.resolve([
							{
								...template,
								type: t,
								style: structuredClone(template.style) as DrawingStyleByType[typeof t]
							}
						]),
					create: (t, n, s) =>
						Promise.resolve({
							...template,
							type: t,
							name: n,
							style: s
						}),
					rename: () => Promise.reject(new Error('not used')),
					overwrite: () => Promise.reject(new Error('not used')),
					delete: () => Promise.resolve()
				}
			}
		});

		const showPriceToggle = page.getByTestId('horizontal-line-show-price-label');
		await expect.element(showPriceToggle).toBeChecked();
		await showPriceToggle.click();
		expect(onCommitStyle).toHaveBeenCalledWith({
			...drawing.style,
			showPriceLabel: false
		});

		// Reset restores default style (including showPriceLabel: true)
		await page.getByRole('button', { name: 'Reset defaults' }).click();
		expect(onCommitStyle).toHaveBeenCalledWith({ ...DEFAULT_HORIZONTAL_LINE_STYLE });

		// Locked state disables inputs and Reset while keeping inline Unlock available
		await mounted.rerender({
			drawing: { ...drawing, locked: true },
			locked: true,
			lockAllDrawings: false,
			onToggleLock,
			onPreviewStyle: vi.fn(),
			onCommitStyle,
			onApplyTemplate,
			onCommitPoints: vi.fn(),
			onClose: vi.fn()
		});
		await expect.element(showPriceToggle).toBeDisabled();
		await expect.element(page.getByRole('button', { name: 'Reset defaults' })).toBeDisabled();
		await page.getByRole('button', { name: 'Unlock Drawing', exact: true }).click();
		expect(onToggleLock).toHaveBeenCalledTimes(1);
	});
});

describe('Horizontal Line chart & toolbar integration', () => {
	it('selects Horizontal Line from DrawingToolbar without shortcut, previews on hover, and places on pointerdown', async () => {
		const host = document.createElement('div');
		host.style.cssText = 'display:flex;width:1000px;height:600px';
		document.body.appendChild(host);
		const candles = Array.from({ length: 40 }, (_, i) => ({
			openTime: 1704067200 + i * 86400,
			open: 150,
			high: 300,
			low: 100,
			close: 250,
			volume: 100,
			isClosed: true
		}));
		const editing = testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] });
		const controller = new ChartController(editing);

		const toolbarHost = document.createElement('div');
		const chartHost = document.createElement('div');
		chartHost.style.cssText = 'flex:1;height:100%';
		host.append(toolbarHost, chartHost);

		try {
			const toolbar = await render(DrawingToolbar, {
				target: toolbarHost,
				props: {
					activeTool: 'pointer',
					onSelect: (tool: DrawingTool) => editing.setActiveTool(tool)
				}
			});
			await render(CandlestickChart, {
				target: chartHost,
				props: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles,
					editing,
					controller,
					indicatorSettings: testIndicatorSettings()
				}
			});

			const hlineBtn = page.getByTestId('tool-horizontal-line');
			await expect.element(hlineBtn).toBeVisible();
			expect(hlineBtn.element().getAttribute('title')).toBe('Horizontal Line');

			await hlineBtn.click();
			await toolbar.rerender({
				activeTool: get(editing).activeTool,
				onSelect: (tool: DrawingTool) => editing.setActiveTool(tool)
			});
			await expect.element(hlineBtn).toHaveAttribute('aria-pressed', 'true');

			const canvas = page.getByTestId('candlestick-canvas').element();
			const rect = canvas.getBoundingClientRect();
			const x = slotX(controller, 25);
			const y = scaleY(controller, 200);

			// Hover shows preview
			canvas.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 1,
					pointerType: 'mouse',
					clientX: rect.left + x,
					clientY: rect.top + y,
					bubbles: true
				})
			);
			expect(get(editing).draftDrawing?.type).toBe('horizontal_line');

			// Single click places immediately, selects it, and returns to pointer tool
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 1,
					pointerType: 'mouse',
					button: 0,
					clientX: rect.left + x,
					clientY: rect.top + y,
					bubbles: true
				})
			);
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0].type).toBe('horizontal_line');
			expect(get(editing).activeTool).toBe('pointer');
			await expect.element(page.getByTestId('horizontal-line-floating-toolbar')).toBeVisible();
		} finally {
			editing.dispose();
			host.remove();
		}
	});
});
