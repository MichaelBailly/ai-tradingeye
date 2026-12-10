import { expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createDrawingEditing, type DrawingPersistence } from './editing';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { loadDefaultRectangleStyle, loadDefaultFibonacciStyle } from '#lib/chart/preferences.ts';

const rectangle: Drawing = {
	id: 'saved',
	pair: 'BTC/USD',
	type: 'rectangle',
	points: [
		{ time: 100, price: 10 },
		{ time: 200, price: 20 }
	],
	style: { ...DEFAULT_RECTANGLE_STYLE },
	createdAt: 1,
	updatedAt: 1
};

it('shows a new Drawing immediately and replaces its selected temporary identity after persistence', async () => {
	let finish!: (drawing: Drawing) => void;
	const persistence: DrawingPersistence = {
		create: () =>
			new Promise((resolve) => {
				finish = resolve;
			}),
		update: () => Promise.resolve(),
		delete: async () => {}
	};
	const editing = createDrawingEditing({ pair: rectangle.pair, persistence, storage: null });
	const saving = editing.create({
		type: rectangle.type,
		points: rectangle.points,
		style: rectangle.style
	});
	const temporary = get(editing).drawings[0];
	expect(temporary).toMatchObject({ pair: 'BTC/USD', points: rectangle.points });
	editing.select(temporary.id);
	finish(rectangle);
	await saving;
	expect(get(editing)).toMatchObject({ drawings: [rectangle], selectedDrawingId: 'saved' });
});

it('previews style immediately, debounces for 150 ms, and flushes on settings close or selection change', () => {
	vi.useFakeTimers();
	try {
		const updates: { id: string; patch: UpdateDrawingInput }[] = [];
		const editing = createDrawingEditing({
			pair: rectangle.pair,
			drawings: [rectangle],
			storage: null,
			persistence: {
				create: () => Promise.resolve(),
				delete: async () => {},
				update: (id, patch) => {
					updates.push({ id, patch });
					return Promise.resolve();
				}
			}
		});
		editing.select('saved');
		editing.openSettings('saved');
		const style = { ...rectangle.style, fillOpacity: 0.4 };
		editing.previewStyle('saved', style);
		expect(get(editing).drawings[0].style).toEqual(style);
		vi.advanceTimersByTime(149);
		expect(updates).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(updates).toEqual([{ id: 'saved', patch: { style } }]);
		editing.previewStyle('saved', { ...style, fillOpacity: 0.3 });
		editing.closeSettings();
		expect(updates).toHaveLength(2);
		editing.previewStyle('saved', { ...style, fillOpacity: 0.1 });
		editing.select(null);
		expect(updates).toHaveLength(3);
		expect(get(editing)).toMatchObject({ selectedDrawingId: null, settingsDrawingId: null });
	} finally {
		vi.useRealTimers();
	}
});

function controlledPersistence() {
	const creations: ReturnType<typeof deferred<Drawing>>[] = [];
	const updates: {
		id: string;
		patch: UpdateDrawingInput;
		result: ReturnType<typeof deferred<Drawing>>;
	}[] = [];
	const deletions: { id: string; result: ReturnType<typeof deferred<void>> }[] = [];
	const persistence: DrawingPersistence = {
		create: () => {
			const result = deferred<Drawing>();
			creations.push(result);
			return result.promise;
		},
		update: (id, patch) => {
			const result = deferred<Drawing>();
			updates.push({ id, patch, result });
			return result.promise;
		},
		delete: (id) => {
			const result = deferred<void>();
			deletions.push({ id, result });
			return result.promise;
		}
	};
	return { persistence, creations, updates, deletions };
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

it('removes a failed optimistic creation and clears its selection', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		pair: rectangle.pair,
		persistence: adapter.persistence,
		storage: null
	});
	const saving = editing.create({
		type: rectangle.type,
		points: rectangle.points,
		style: rectangle.style
	});
	editing.select(get(editing).drawings[0].id);
	adapter.creations[0].reject(new Error('offline'));
	await saving;
	expect(get(editing)).toMatchObject({ drawings: [], selectedDrawingId: null });
});

const fibonacci: Drawing = {
	...rectangle,
	id: 'fibonacci',
	type: 'fibonacci_retracement',
	style: structuredClone(DEFAULT_FIBONACCI_RETRACEMENT_STYLE)
};

it.each([rectangle, fibonacci])(
	'commits points optimistically and uses the persisted Drawing for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			pair: drawing.pair,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const saving = editing.commitPoints(drawing.id, points);
		expect(get(editing).drawings[0].points).toEqual(points);
		expect(adapter.updates[0]).toMatchObject({ id: drawing.id, patch: { points } });
		adapter.updates[0].result.resolve({ ...drawing, points, updatedAt: 123 });
		await saving;
		expect(get(editing).drawings[0]).toEqual({ ...drawing, points, updatedAt: 123 });
	}
);

it.each([rectangle, fibonacci])(
	'rolls back a failed style save but retains independent defaults for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const values = new Map<string, string>();
		const storage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => {
				values.set(key, value);
			}
		};
		const editing = createDrawingEditing({
			pair: drawing.pair,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage
		});
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderColor: '#abcdef' }
				: { ...drawing.style, reverse: true };
		editing.previewStyle(drawing.id, style);
		const saving = editing.commitStyle(drawing.id, style);
		expect(get(editing).drawings[0].style).toEqual(style);
		adapter.updates[0].result.reject(new Error('offline'));
		await saving;
		expect(get(editing).drawings[0]).toEqual(drawing);
		expect(values.size).toBe(1);
		expect(loadDefaultRectangleStyle(storage)).toEqual(
			drawing.type === 'rectangle' ? style : DEFAULT_RECTANGLE_STYLE
		);
		expect(loadDefaultFibonacciStyle(storage)).toEqual(
			drawing.type === 'fibonacci_retracement' ? style : DEFAULT_FIBONACCI_RETRACEMENT_STYLE
		);
	}
);

it.each([rectangle, fibonacci])(
	'hides deletion immediately and restores a failed deletion unselected for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			pair: drawing.pair,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		editing.select(drawing.id);
		editing.openSettings(drawing.id);
		const deleting = editing.delete(drawing.id);
		expect(get(editing)).toMatchObject({
			drawings: [],
			selectedDrawingId: null,
			settingsDrawingId: null
		});
		adapter.deletions[0].result.reject(new Error('offline'));
		await deleting;
		expect(get(editing)).toMatchObject({ drawings: [drawing], selectedDrawingId: null });
		const retry = editing.delete(drawing.id);
		adapter.deletions[1].result.resolve();
		await retry;
		expect(get(editing).drawings).toEqual([]);
	}
);

it('continues editing with unavailable or throwing preference storage', () => {
	const editing = createDrawingEditing({
		pair: rectangle.pair,
		drawings: [rectangle],
		persistence: controlledPersistence().persistence,
		storage: {
			getItem() {
				throw new Error('blocked');
			},
			setItem() {
				throw new Error('blocked');
			}
		}
	});
	editing.previewStyle(rectangle.id, { ...rectangle.style, fillOpacity: 0.4 });
	expect(get(editing).defaultRectangleStyle.fillOpacity).toBe(0.4);
	void editing.delete(rectangle.id);
});
