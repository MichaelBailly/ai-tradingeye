import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createDrawingEditing } from './editing';
import { loadDefaultHorizontalLineStyle } from '#lib/chart/preferences.ts';
import {
	DEFAULT_HORIZONTAL_LINE_STYLE,
	validateCreateDrawingInput,
	validateHorizontalLinePoints,
	validateHorizontalLineStyle,
	validateUpdateDrawingInput,
	type HorizontalLineDrawing
} from '#lib/types/drawings.ts';
import { validateCreateDrawingTemplateInput } from '#lib/types/drawingTemplates.ts';

describe('Horizontal Line schema validation', () => {
	it('accepts a 1-point Horizontal Line (including zero and negative prices) and rejects 2-point or non-finite payloads', () => {
		const valid = validateCreateDrawingInput({
			instrument: 'KRAKEN:BTC/USD',
			type: 'horizontal_line',
			points: [{ time: 1704067200, price: 42500.5 }],
			style: {
				color: '#FF9800',
				opacity: 0.75,
				lineWidth: 2,
				lineStyle: 'dashed',
				showPriceLabel: false
			}
		});
		expect(valid.ok).toBe(true);
		if (valid.ok && valid.value.type === 'horizontal_line') {
			expect(valid.value.points).toEqual([{ time: 1704067200, price: 42500.5 }]);
			expect(valid.value.style).toEqual({
				color: '#ff9800',
				opacity: 0.75,
				lineWidth: 2,
				lineStyle: 'dashed',
				showPriceLabel: false
			});
		}

		expect(
			validateHorizontalLinePoints([
				{ time: 1, price: 10 },
				{ time: 2, price: 20 }
			]).ok
		).toBe(false);
		expect(validateHorizontalLinePoints([{ time: 1, price: 0 }]).ok).toBe(true);
		expect(validateHorizontalLinePoints([{ time: 1, price: -12.5 }]).ok).toBe(true);
		expect(validateHorizontalLinePoints([{ time: 1, price: Number.NaN }]).ok).toBe(false);
		expect(validateHorizontalLinePoints([{ time: 1, price: Number.POSITIVE_INFINITY }]).ok).toBe(
			false
		);
		expect(validateHorizontalLineStyle({ showPriceLabel: 'yes' }).ok).toBe(false);
		expect(validateHorizontalLineStyle({ lineWidth: 5 }).ok).toBe(false);
	});

	it('validates Horizontal Line Drawing Templates including showPriceLabel', () => {
		const ok = validateCreateDrawingTemplateInput({
			type: 'horizontal_line',
			name: 'Support Level',
			style: {
				color: '#26a69a',
				opacity: 0.8,
				lineWidth: 2,
				lineStyle: 'solid',
				showPriceLabel: true
			}
		});
		expect(ok.ok).toBe(true);

		const missingField = validateCreateDrawingTemplateInput({
			type: 'horizontal_line',
			name: 'Incomplete',
			style: {
				color: '#26a69a',
				opacity: 0.8,
				lineWidth: 2,
				lineStyle: 'solid'
			}
		});
		expect(missingField.ok).toBe(false);
	});

	it('validates partial Horizontal Line updates', () => {
		const existing: HorizontalLineDrawing = {
			locked: false,
			id: 'hl-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'horizontal_line',
			points: [{ time: 100, price: 250 }],
			style: { ...DEFAULT_HORIZONTAL_LINE_STYLE },
			createdAt: 0,
			updatedAt: 0
		};
		const updated = validateUpdateDrawingInput({ style: { showPriceLabel: false } }, existing);
		expect(updated.ok).toBe(true);
		if (updated.ok) {
			expect(updated.value.style).toEqual({
				...DEFAULT_HORIZONTAL_LINE_STYLE,
				showPriceLabel: false
			});
		}
	});
});

describe('Horizontal Line DrawingEditing lifecycle', () => {
	it('applies independent template settings and remembers defaults without changing the anchor', async () => {
		const drawing: HorizontalLineDrawing = {
			locked: false,
			id: 'hl',
			instrument: 'KRAKEN:BTC/USD',
			type: 'horizontal_line',
			points: [{ time: 100, price: 250 }],
			style: { ...DEFAULT_HORIZONTAL_LINE_STYLE },
			createdAt: 0,
			updatedAt: 0
		};
		const values = new Map<string, string>();
		const storage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => {
				values.set(key, value);
			}
		};
		const update = vi.fn(() => Promise.resolve());
		const onDrawingDefaultsChange = vi.fn();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			storage,
			onDrawingDefaultsChange,
			persistence: { create: () => Promise.resolve(), update, delete: () => Promise.resolve() }
		});
		const template = {
			id: 'template',
			type: 'horizontal_line' as const,
			name: 'Resistance',
			style: {
				color: '#ef5350',
				opacity: 0.7,
				lineWidth: 2,
				lineStyle: 'dashed' as const,
				showPriceLabel: false
			},
			createdAt: 0,
			updatedAt: 0,
			revision: 1
		};
		await editing.applyTemplate('hl', template);
		expect(get(editing).drawings[0]).toMatchObject({
			points: drawing.points,
			style: template.style
		});
		expect(loadDefaultHorizontalLineStyle(storage)).toEqual(template.style);
		expect(onDrawingDefaultsChange).toHaveBeenCalledWith(
			expect.objectContaining({ horizontalLine: template.style })
		);
		template.style.color = '#ffffff';
		expect(get(editing).drawings[0].style).toMatchObject({ color: '#ef5350' });
		expect(update).toHaveBeenCalledWith('hl', {
			style: { ...template.style, color: '#ef5350' }
		});
	});

	it('rolls back a failed Horizontal Line field without losing subsequent independent edits', async () => {
		let reject!: () => void;
		const update = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise((_resolve, fail) => {
						reject = () => fail(new Error('offline'));
					})
			)
			.mockResolvedValue(undefined);
		const drawing: HorizontalLineDrawing = {
			locked: false,
			id: 'hl',
			instrument: 'KRAKEN:BTC/USD',
			type: 'horizontal_line',
			points: [{ time: 100, price: 250 }],
			style: { ...DEFAULT_HORIZONTAL_LINE_STYLE },
			createdAt: 0,
			updatedAt: 0
		};
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			storage: null,
			scheduler: { schedule: () => () => {} },
			persistence: { create: () => Promise.resolve(), update, delete: () => Promise.resolve() }
		});
		const first = editing.commitStyle('hl', { ...drawing.style, showPriceLabel: false });
		const second = editing.commitStyle('hl', {
			...drawing.style,
			showPriceLabel: false,
			lineWidth: 3
		});
		reject();
		await Promise.all([first, second]);
		expect(get(editing).drawings[0].style).toEqual({
			...DEFAULT_HORIZONTAL_LINE_STYLE,
			lineWidth: 3
		});
		expect(update.mock.calls[1]).toEqual([
			'hl',
			{ style: { ...DEFAULT_HORIZONTAL_LINE_STYLE, lineWidth: 3 } }
		]);
	});
});
