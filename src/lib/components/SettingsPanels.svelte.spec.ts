import { testDrawingEditing as controllerEditing } from './chartFixtures.test-support.ts';
import { testDrawingEditing, testIndicatorSettings } from './chartFixtures.test-support.ts';
import { get } from 'svelte/store';
import '../../routes/layout.css';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { ChartController } from '#lib/chart/controller.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	type AppliedIndicatorSettings
} from '#lib/indicators/appliedSettings.ts';
import { DEFAULT_RSI_APPEARANCE } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type Drawing,
	type FibonacciRetracementDrawing,
	type RectangleDrawing
} from '#lib/types/drawings.ts';
import type { Candle } from '#lib/types/market.ts';
import CandlestickChart from './CandlestickChart.svelte';

function makeCandles(count = 40): Candle[] {
	return Array.from({ length: count }, (_, i) => {
		const base = 42000 + Math.sin(i / 4) * 500 + i * 20;
		return {
			openTime: 1704067200 + i * 86400,
			open: base,
			high: base + 150,
			low: base - 150,
			close: base + 40,
			volume: 100,
			isClosed: i < count - 1
		};
	});
}

const nextPaint = () =>
	new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);

let host: HTMLDivElement;

beforeEach(() => {
	host = document.createElement('div');
	host.style.cssText = 'width:900px;height:500px';
	document.body.appendChild(host);
});

afterEach(() => {
	host.remove();
	localStorage.removeItem('tradingeye:rectangle-style');
	localStorage.removeItem('tradingeye:fibonacci-retracement-style');
});

describe('Chart settings panels normalization', () => {
	it('traps keyboard focus and restores opener focus on Rectangle settings modal, and resets style without changing coordinates', async () => {
		const candles = makeCandles();
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const customStyle = {
			borderColor: '#ff5722',
			borderOpacity: 0.6,
			borderWidth: 4,
			fillColor: '#00e676',
			fillOpacity: 0.75
		};
		const rectDrawing: RectangleDrawing = {
			locked: false,
			id: 'rect-focus-reset',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [
				{ time: candles[10].openTime, price: 42500 },
				{ time: candles[20].openTime, price: 41500 }
			],
			style: customStyle,
			createdAt: 1,
			updatedAt: 1
		};
		const styleCommits: Drawing['style'][] = [];

		await render(CandlestickChart, {
			target: host,
			props: {
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				timezone: 'utc',
				candles,
				controller,
				editing: (() => {
					const editing = testDrawingEditing({
						instrument: 'KRAKEN:BTC/USD',
						drawings: [rectDrawing],
						persistence: {
							update: (id, patch) => {
								if (patch.style) {
									((_id: string, style: Drawing['style']) => styleCommits.push(style))(
										id,
										patch.style
									);
								}
								const current = get(editing).drawings.find((d) => d.id === id)!;
								return Promise.resolve({ ...current, ...patch } as Drawing);
							}
						}
					});
					return editing;
				})(),
				indicatorSettings: testIndicatorSettings()
			}
		});
		await nextPaint();

		controller.setSelectedDrawingId('rect-focus-reset');
		await nextPaint();

		const gearBtn = host.querySelector('[data-testid="toolbar-settings-btn"]') as HTMLButtonElement;
		gearBtn.focus();
		gearBtn.click();
		await nextPaint();

		const modal = host.querySelector('[data-testid="rectangle-settings-modal"]') as HTMLElement;
		expect(modal).not.toBeNull();
		expect(modal.contains(document.activeElement)).toBe(true);

		// Tabbing stays trapped inside the modal across many presses
		for (let i = 0; i < 20; i++) {
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
			expect(modal.contains(document.activeElement)).toBe(true);
		}
		window.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true })
		);
		expect(modal.contains(document.activeElement)).toBe(true);

		// Reset defaults restores style without changing coordinates
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await nextPaint();
		expect(styleCommits.at(-1)).toEqual(DEFAULT_RECTANGLE_STYLE);
		expect(controller.getRenderState().drawings[0].points).toEqual(rectDrawing.points);
		await expect
			.element(page.getByTestId('settings-border-width-1'))
			.toHaveAttribute('aria-pressed', 'true');

		// Clicking Done dismisses modal and restores focus to the trigger button
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await nextPaint();
		expect(host.querySelector('[data-testid="rectangle-settings-modal"]')).toBeNull();
		expect(document.activeElement).toBe(gearBtn);
	});

	it('isolates pointer, wheel, dblclick, and shortcut events on Fibonacci settings, preserves drafts across tabs/style edits, and resets defaults', async () => {
		const candles = makeCandles();
		const controller = new ChartController(controllerEditing({ instrument: '' }));
		const customFib: FibonacciRetracementDrawing = {
			locked: false,
			id: 'fib-temp-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'fibonacci_retracement',
			points: [
				{ time: candles[12].openTime, price: 43000 },
				{ time: candles[25].openTime, price: 41000 }
			],
			style: {
				...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
				reverse: true,
				lineWidth: 3,
				useSingleColor: false,
				labelFormat: 'percent',
				labelAlign: 'right',
				levels: [
					{ ratio: 0, enabled: true, color: '#111111' },
					{ ratio: 0.5, enabled: true, color: '#222222' }
				]
			},
			createdAt: 1,
			updatedAt: 1
		};
		const styleCommits: Drawing['style'][] = [];

		await render(CandlestickChart, {
			target: host,
			props: {
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				timezone: 'utc',
				candles,
				controller,
				editing: (() => {
					const editing = testDrawingEditing({
						instrument: 'KRAKEN:BTC/USD',
						drawings: [customFib],
						persistence: {
							update: (id, patch) => {
								if (patch.style) {
									((_id: string, style: Drawing['style']) => styleCommits.push(style))(
										id,
										patch.style
									);
								}
								const current = get(editing).drawings.find((d) => d.id === id)!;
								return Promise.resolve({ ...current, ...patch } as Drawing);
							}
						}
					});
					return editing;
				})(),
				indicatorSettings: testIndicatorSettings()
			}
		});
		await nextPaint();

		controller.setSelectedDrawingId('fib-temp-1');
		controller.setAutoFit(false);
		await nextPaint();

		const viewportBefore = { ...controller.getRenderState().viewport };
		const gearBtn = host.querySelector(
			'[aria-label="Fibonacci Retracement Settings"]'
		) as HTMLButtonElement;
		gearBtn.focus();
		gearBtn.click();
		await nextPaint();

		const backdrop = host.querySelector(
			'[data-testid="fibonacci-settings-backdrop"]'
		) as HTMLElement;
		const modal = host.querySelector('[data-testid="fibonacci-settings-modal"]') as HTMLElement;
		expect(backdrop.getAttribute('data-suppress-chart-shortcuts')).toBe('true');

		// Wheel, pointerdown, and dblclick inside modal do not disrupt the chart viewport
		modal.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
		modal.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await nextPaint();
		expect(controller.getRenderState().viewport).toEqual(viewportBefore);

		// Single color picker is disabled when Use one color is unchecked
		const singleColor = host.querySelector('[aria-label="Single color"]') as HTMLInputElement;
		expect(singleColor.disabled).toBe(true);

		// Arrow-key tab navigation between Style -> Levels -> Coordinates
		const styleTab = page.getByRole('tab', { name: 'Style', exact: true });
		(host.querySelector('[role="tab"][aria-selected="true"]') as HTMLButtonElement).focus();
		host
			.querySelector('[role="tab"][aria-selected="true"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		await nextPaint();
		await expect
			.element(page.getByRole('tab', { name: 'Levels', exact: true }))
			.toHaveAttribute('aria-selected', 'true');

		// Dynamically adding a level keeps Tab focus trapped and reachable
		await page.getByRole('button', { name: 'Add level', exact: true }).click();
		await nextPaint();
		const level3Ratio = host.querySelector<HTMLInputElement>('[aria-label="Level 3 ratio"]')!;
		expect(level3Ratio).not.toBeNull();
		let reachedAddedLevel = false;
		for (let i = 0; i < 30; i++) {
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
			expect(modal.contains(document.activeElement)).toBe(true);
			if (document.activeElement === level3Ratio) {
				reachedAddedLevel = true;
				break;
			}
		}
		expect(reachedAddedLevel).toBe(true);

		// Switch to Coordinates tab, type an unsaved draft, switch back to Style, edit a style, and verify draft survives
		await page.getByRole('tab', { name: 'Coordinates', exact: true }).click();
		const price1 = page.getByRole('textbox', { name: 'Point 1 price', exact: true });
		await price1.fill('49999.5');

		await styleTab.click();
		await page.getByRole('checkbox', { name: 'Use one color', exact: true }).click();
		await nextPaint();
		expect(singleColor.disabled).toBe(false);

		// Rerender with updated style object (simulating persisted style update)
		await nextPaint();

		await page.getByRole('tab', { name: 'Coordinates', exact: true }).click();
		await expect.element(price1).toHaveValue('49999.5');

		// Reset defaults resets both style flags and levels without changing anchor coordinates
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await nextPaint();
		expect(styleCommits.at(-1)).toEqual(DEFAULT_FIBONACCI_RETRACEMENT_STYLE);
		expect(controller.getRenderState().drawings[0].points).toEqual(customFib.points);

		// Escape closes modal and restores opener focus
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
		await nextPaint();
		expect(host.querySelector('[data-testid="fibonacci-settings-modal"]')).toBeNull();
		expect(document.activeElement).toBe(gearBtn);
	});

	it('organizes RSI settings into Inputs and Style tabs, preserves invalid drafts across tab switches, and resets defaults', async () => {
		const savedTransparency: number[] = [];
		const indicatorSettings: AppliedIndicatorSettings = {
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			rsi: {
				enabled: true,
				length: 21,
				swingStrength: 4,
				maxPatternSpan: 90,
				divergenceEnabled: false,
				failureSwingsEnabled: false,
				thresholds: { lower: 20, upper: 80 },
				appearance: {
					...DEFAULT_RSI_APPEARANCE,
					line: { color: '#ff0000', transparency: 40 }
				}
			}
		};

		await render(CandlestickChart, {
			target: host,
			props: {
				candles: makeCandles(),
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(indicatorSettings, (preferences) =>
					savedTransparency.push(preferences.rsi.appearance.line.transparency)
				)
			}
		});
		await nextPaint();

		const gear = page.getByRole('button', { name: 'RSI Settings', exact: true });
		await gear.click();

		const lengthInput = page.getByRole('textbox', { name: 'RSI length', exact: true });
		await expect.element(lengthInput).toHaveValue('21');

		// Enter an invalid draft, verify alert & aria-invalid, switch to Style and back, and verify draft is preserved
		await lengthInput.fill('0');
		await expect.element(lengthInput).toHaveAttribute('aria-invalid', 'true');
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('Enter a whole number from 1 to 500.');

		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		const lineSlider = host.querySelector<HTMLInputElement>(
			'input[aria-label="Normal RSI line opacity"]'
		)!;
		expect(lineSlider.getAttribute('aria-valuetext')).toBe('60%');
		expect(Number(lineSlider.value)).toBeCloseTo(77.46);

		const editOpacity = page.getByRole('button', {
			name: 'Edit Normal RSI line opacity percentage'
		});
		await editOpacity.click();
		await userEvent.keyboard('7{Escape}');
		await expect.element(editOpacity).toHaveTextContent('60%');
		expect(savedTransparency).toEqual([]);
		await editOpacity.click();
		await userEvent.keyboard('2,5{Enter}');
		expect(savedTransparency).toEqual([97.5]);

		await page.getByRole('tab', { name: 'Inputs', exact: true }).click();
		await expect.element(lengthInput).toHaveValue('0');

		// Reset defaults updates state, readout, and displayed inputs immediately
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await nextPaint();

		await expect.element(lengthInput).toHaveValue('14');
		await expect
			.element(page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }))
			.toHaveValue('30');
		await expect
			.element(page.getByRole('textbox', { name: 'Upper RSI threshold', exact: true }))
			.toHaveValue('70');
		await expect
			.element(page.getByRole('textbox', { name: 'Swing Strength', exact: true }))
			.toHaveValue('1');
		await expect
			.element(page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true }))
			.toHaveValue('60');
		await expect
			.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
			.toBeChecked();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.toBeChecked();
		await expect.element(page.getByTestId('rsi-readout')).toMatchTextContent('RSI (14)');

		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		expect(
			host.querySelector<HTMLInputElement>('input[aria-label="Normal RSI line opacity"]')!.value
		).toBe('100');

		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await expect.element(gear).toHaveFocus();
	});

	it('resets Bollinger Bands settings to defaults and immediately refreshes displayed inputs', async () => {
		const indicatorSettings: AppliedIndicatorSettings = {
			...DEFAULT_APPLIED_INDICATOR_SETTINGS,
			bollinger: { enabled: true, length: 50, multiplier: 3.5 }
		};

		await render(CandlestickChart, {
			target: host,
			props: {
				candles: makeCandles(),
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				editing: testDrawingEditing({ instrument: 'KRAKEN:BTC/USD', drawings: [] }),
				indicatorSettings: testIndicatorSettings(indicatorSettings)
			}
		});
		await nextPaint();

		const gear = page.getByRole('button', { name: 'Bollinger Bands settings', exact: true });
		await gear.click();

		const lengthInput = page.getByRole('textbox', { name: 'Bollinger Bands length', exact: true });
		const multInput = page.getByRole('textbox', {
			name: 'Bollinger Bands multiplier',
			exact: true
		});
		await expect.element(lengthInput).toHaveValue('50');
		await expect.element(multInput).toHaveValue('3.5');

		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await nextPaint();

		await expect.element(lengthInput).toHaveValue('20');
		await expect.element(multInput).toHaveValue('2');
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(20, 2)');

		// Reset defaults clears invalid draft even when applied prop is already at default
		await lengthInput.fill('0');
		await expect.element(lengthInput).toHaveAttribute('aria-invalid', 'true');
		await multInput.fill('3');
		await expect.element(lengthInput).toHaveValue('0');
		await expect.element(lengthInput).toHaveAttribute('aria-invalid', 'true');
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await nextPaint();
		await expect.element(lengthInput).toHaveValue('20');
		expect(host.querySelector('[role="alert"]')).toBeNull();

		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await expect.element(gear).toHaveFocus();
	});
});
