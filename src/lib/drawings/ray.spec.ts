import { expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createDrawingEditing } from './editing';
import { loadDefaultRayStyle } from '#lib/chart/preferences.ts';
import { DEFAULT_RAY_STYLE, type RayDrawing } from '#lib/types/drawings.ts';

it('applies independent Ray template settings and remembers defaults without changing anchors', async () => {
	const drawing: RayDrawing = {
		locked: false,
		id: 'ray',
		instrument: 'KRAKEN:BTC/USD',
		type: 'ray',
		points: [
			{ time: 100, price: 100 },
			{ time: 200, price: 200 }
		],
		style: { ...DEFAULT_RAY_STYLE },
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
	const editing = createDrawingEditing({
		instrument: drawing.instrument,
		drawings: [drawing],
		storage,
		persistence: { create: () => Promise.resolve(), update, delete: () => Promise.resolve() }
	});
	const template = {
		id: 'template',
		type: 'ray' as const,
		name: 'Dashed',
		style: { color: '#aabbcc', opacity: 0.5, lineWidth: 3, lineStyle: 'dashed' as const },
		createdAt: 0,
		updatedAt: 0,
		revision: 1
	};
	await editing.applyTemplate('ray', template);
	expect(get(editing).drawings[0]).toMatchObject({ points: drawing.points, style: template.style });
	expect(loadDefaultRayStyle(storage)).toEqual(template.style);
	template.style.color = '#ffffff';
	expect(get(editing).drawings[0].style).toMatchObject({ color: '#aabbcc' });
	expect(update).toHaveBeenCalledWith('ray', { style: { ...template.style, color: '#aabbcc' } });
});

it('rolls back a failed Ray field without losing subsequent independent style edits', async () => {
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
	const drawing: RayDrawing = {
		locked: false,
		id: 'ray',
		instrument: 'KRAKEN:BTC/USD',
		type: 'ray',
		points: [
			{ time: 100, price: 100 },
			{ time: 200, price: 200 }
		],
		style: { ...DEFAULT_RAY_STYLE },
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
	const first = editing.commitStyle('ray', { ...drawing.style, color: '#ffffff' });
	const second = editing.commitStyle('ray', { ...drawing.style, color: '#ffffff', lineWidth: 3 });
	reject();
	await Promise.all([first, second]);
	expect(get(editing).drawings[0].style).toEqual({ ...DEFAULT_RAY_STYLE, lineWidth: 3 });
	expect(update.mock.calls[1]).toEqual(['ray', { style: { ...DEFAULT_RAY_STYLE, lineWidth: 3 } }]);
});
