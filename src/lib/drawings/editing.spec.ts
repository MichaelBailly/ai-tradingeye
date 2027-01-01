import { expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createDrawingEditing, type DrawingPersistence } from './editing';
import {
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type Drawing,
	type DrawingDraft,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { loadDefaultRectangleStyle, loadDefaultFibonacciStyle } from '#lib/chart/preferences.ts';

const rectangle: Drawing = {
	locked: false,
	id: 'saved',
	instrument: 'KRAKEN:BTC/USD',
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
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		persistence,
		storage: null
	});
	const saving = editing.create({
		type: rectangle.type,
		points: rectangle.points,
		style: rectangle.style
	});
	const temporary = get(editing).drawings[0];
	expect(temporary).toMatchObject({
		instrument: 'KRAKEN:BTC/USD',
		points: rectangle.points
	});
	editing.select(temporary.id);
	finish(rectangle);
	await saving;
	expect(get(editing)).toMatchObject({
		drawings: [rectangle],
		selectedDrawingId: 'saved'
	});
});

it('previews style immediately, debounces for 150 ms, and flushes on settings close or selection change', async () => {
	vi.useFakeTimers();
	try {
		const updates: { id: string; patch: UpdateDrawingInput }[] = [];
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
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
		await vi.advanceTimersByTimeAsync(1);
		expect(updates).toEqual([{ id: 'saved', patch: { style } }]);
		editing.previewStyle('saved', { ...style, fillOpacity: 0.3 });
		editing.closeSettings();
		await Promise.resolve();
		expect(updates).toHaveLength(2);
		editing.previewStyle('saved', { ...style, fillOpacity: 0.1 });
		editing.select(null);
		await Promise.resolve();
		expect(updates).toHaveLength(3);
		expect(get(editing)).toMatchObject({
			selectedDrawingId: null,
			settingsDrawingId: null
		});
	} finally {
		vi.useRealTimers();
	}
});

function controlledPersistence() {
	const loads: {
		instrument: string;
		result: ReturnType<typeof deferred<Drawing[]>>;
	}[] = [];
	const creations: ReturnType<typeof deferred<Drawing>>[] = [];
	const updates: {
		id: string;
		patch: UpdateDrawingInput;
		result: ReturnType<typeof deferred<Drawing>>;
	}[] = [];
	const deletions: { id: string; result: ReturnType<typeof deferred<void>> }[] = [];
	const persistence: DrawingPersistence = {
		load: (instrument) => {
			const result = deferred<Drawing[]>();
			loads.push({ instrument, result });
			return result.promise;
		},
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
	return { persistence, creations, updates, deletions, loads };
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
		instrument: rectangle.instrument,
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
			instrument: drawing.instrument,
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
		expect(adapter.updates[0]).toMatchObject({
			id: drawing.id,
			patch: { points }
		});
		adapter.updates[0].result.resolve({ ...drawing, points, updatedAt: 123 });
		await saving;
		expect(get(editing).drawings[0]).toEqual({
			...drawing,
			points,
			updatedAt: 123
		});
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
			instrument: drawing.instrument,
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
			instrument: drawing.instrument,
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
		expect(get(editing)).toMatchObject({
			drawings: [drawing],
			selectedDrawingId: null
		});
		const retry = editing.delete(drawing.id);
		adapter.deletions[1].result.resolve();
		await retry;
		expect(get(editing).drawings).toEqual([]);
	}
);

it('continues editing with unavailable or throwing preference storage', () => {
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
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

it.each([rectangle, fibonacci])(
	'preserves style followed by points while saving $type in order',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const first = editing.commitStyle(drawing.id, style);
		const second = editing.commitPoints(drawing.id, points);
		expect(get(editing).drawings[0]).toMatchObject({ style, points });
		expect(adapter.updates).toHaveLength(1);
		adapter.updates[0].result.resolve({ ...drawing, style } as Drawing);
		await first;
		expect(get(editing).drawings[0]).toMatchObject({ style, points });
		expect(adapter.updates[1].patch).toEqual({ points });
		adapter.updates[1].result.resolve({ ...drawing, style, points } as Drawing);
		await second;
		expect(get(editing).drawings[0]).toMatchObject({ style, points });
	}
);

it.each([rectangle, fibonacci])(
	'removes failed style fields without resubmitting them with later settings for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const firstStyle =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		const nextStyle =
			drawing.type === 'rectangle'
				? { ...firstStyle, fillColor: '#abcdef' }
				: { ...firstStyle, reverse: true };
		const expectedStyle =
			drawing.type === 'rectangle'
				? { ...drawing.style, fillColor: '#abcdef' }
				: { ...drawing.style, reverse: true };
		const first = editing.commitStyle(drawing.id, firstStyle);
		const second = editing.commitStyle(drawing.id, nextStyle);
		adapter.updates[0].result.reject(new Error('offline'));
		await first;
		expect(get(editing).drawings[0].style).toEqual(expectedStyle);
		expect(get(editing).updateError).toBe('Unable to save Drawing changes.');
		expect(adapter.updates[1].patch).toEqual({ style: expectedStyle });
		adapter.updates[1].result.resolve({
			...drawing,
			style: expectedStyle
		} as Drawing);
		await second;
		expect(get(editing).drawings[0].style).toEqual(expectedStyle);
		const manual = editing.commitStyle(drawing.id, firstStyle);
		expect(adapter.updates).toHaveLength(3);
		adapter.updates[2].result.resolve({
			...drawing,
			style: firstStyle
		} as Drawing);
		await manual;
		expect(get(editing).drawings[0].style).toEqual(firstStyle);
	}
);

it.each([rectangle, fibonacci])(
	'keeps points followed by repeated style intent, including an uncommitted preview, for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		const latestStyle =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 4 }
				: { ...drawing.style, lineWidth: 4 };
		const first = editing.commitPoints(drawing.id, points);
		const second = editing.commitStyle(drawing.id, style);
		editing.previewStyle(drawing.id, latestStyle);
		adapter.updates[0].result.resolve({ ...drawing, points });
		await first;
		expect(get(editing).drawings[0]).toMatchObject({
			points,
			style: latestStyle
		});
		expect(adapter.updates[1].patch).toEqual({ style });
		adapter.updates[1].result.reject(new Error('offline'));
		await second;
		expect(get(editing).drawings[0]).toMatchObject({
			points,
			style: latestStyle
		});
		const third = editing.commitStyle(drawing.id, latestStyle);
		expect(adapter.updates[2].patch).toEqual({ style: latestStyle });
		adapter.updates[2].result.resolve({
			...drawing,
			points,
			style: latestStyle
		} as Drawing);
		await third;
		expect(get(editing).drawings[0]).toMatchObject({
			points,
			style: latestStyle
		});
	}
);

it.each([rectangle, fibonacci])(
	'rolls back only failed anchor fields and preserves later anchor intent for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const points: Drawing['points'] = [{ time: 300, price: 30 }, drawing.points[1]];
		const later: Drawing['points'] = [
			{ time: 300, price: 35 },
			{ time: 400, price: 40 }
		];
		const expected: Drawing['points'] = [
			{ time: 100, price: 35 },
			{ time: 400, price: 40 }
		];
		const first = editing.commitPoints(drawing.id, points);
		const second = editing.commitPoints(drawing.id, later);
		adapter.updates[0].result.reject(new Error('offline'));
		await first;
		expect(get(editing).drawings[0].points).toEqual(expected);
		expect(adapter.updates[1].patch).toEqual({ points: expected });
		adapter.updates[1].result.resolve({ ...drawing, points: expected });
		await second;
		expect(get(editing).drawings[0].points).toEqual(expected);
	}
);

it('saves different Drawings independently and clears update feedback after four seconds without retrying', async () => {
	vi.useFakeTimers();
	try {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			drawings: [rectangle, fibonacci],
			persistence: adapter.persistence,
			storage: null
		});
		const first = editing.commitStyle(rectangle.id, {
			...rectangle.style,
			borderWidth: 3
		});
		const second = editing.commitStyle(fibonacci.id, {
			...fibonacci.style,
			reverse: true
		});
		expect(adapter.updates.map((update) => update.id)).toEqual(['saved', 'fibonacci']);
		adapter.updates[1].result.resolve({
			...fibonacci,
			style: { ...fibonacci.style, reverse: true }
		});
		await second;
		expect(get(editing).drawings[1].style).toMatchObject({ reverse: true });
		adapter.updates[0].result.reject(new Error('offline'));
		await first;
		expect(get(editing).drawings[0]).toEqual(rectangle);
		expect(get(editing).updateError).toBeTruthy();
		await vi.advanceTimersByTimeAsync(3999);
		expect(get(editing).updateError).toBeTruthy();
		await vi.advanceTimersByTimeAsync(1);
		expect(get(editing).updateError).toBeNull();
		expect(adapter.updates).toHaveLength(2);
	} finally {
		vi.useRealTimers();
	}
});

it('keeps a later Fibonacci levels setting valid when an earlier list change fails', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: fibonacci.instrument,
		drawings: [fibonacci],
		persistence: adapter.persistence,
		storage: null
	});
	const added = {
		...fibonacci.style,
		levels: [...fibonacci.style.levels, { ratio: 5, enabled: true, color: '#abcdef' }]
	};
	const later = {
		...added,
		levels: [...added.levels.slice(0, -1), { ratio: 5, enabled: false, color: '#abcdef' }]
	};
	const first = editing.commitStyle(fibonacci.id, added);
	const second = editing.commitStyle(fibonacci.id, later);
	adapter.updates[0].result.reject(new Error('offline'));
	await first;
	expect(get(editing).drawings[0].style).toEqual(later);
	expect(adapter.updates[1].patch).toEqual({ style: later });
	adapter.updates[1].result.resolve({ ...fibonacci, style: later });
	await second;
	expect(get(editing).drawings[0].style).toEqual(later);
});

it.each([rectangle, fibonacci])(
	'continues a queued move after a failed style update for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const first = editing.commitStyle(drawing.id, style);
		const second = editing.commitPoints(drawing.id, points);
		adapter.updates[0].result.reject(new Error('offline'));
		await first;
		expect(get(editing).drawings[0]).toMatchObject({
			style: drawing.style,
			points
		});
		expect(adapter.updates[1].patch).toEqual({ points });
		adapter.updates[1].result.resolve({ ...drawing, points });
		await second;
		expect(get(editing).drawings[0]).toMatchObject({
			style: drawing.style,
			points
		});
	}
);

it('rolls back a failed Fibonacci level color while retaining a later independent level setting', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: fibonacci.instrument,
		drawings: [fibonacci],
		persistence: adapter.persistence,
		storage: null
	});
	const style = structuredClone(fibonacci.style);
	style.levels[0].color = '#abcdef';
	const later = structuredClone(style);
	later.levels[1].enabled = false;
	const expected = structuredClone(fibonacci.style);
	expected.levels[1].enabled = false;
	const first = editing.commitStyle(fibonacci.id, style);
	const second = editing.commitStyle(fibonacci.id, later);
	adapter.updates[0].result.reject(new Error('offline'));
	await first;
	expect(get(editing).drawings[0].style).toEqual(expected);
	expect(adapter.updates[1].patch).toEqual({ style: expected });
	adapter.updates[1].result.resolve({ ...fibonacci, style: expected });
	await second;
	expect(get(editing).drawings[0].style).toEqual(expected);
});

it.each([rectangle, fibonacci])(
	'queues movement, resizing and style during creation and retains settings for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			persistence: adapter.persistence,
			storage: null
		});
		const creating = editing.create(drawing);
		const id = get(editing).drawings[0].id;
		editing.select(id);
		editing.openSettings(id);
		const moved: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const resized: Drawing['points'] = [moved[0], { time: 500, price: 50 }];
		const move = editing.commitPoints(id, moved);
		const resize = editing.commitPoints(id, resized);
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		editing.previewStyle(id, style);
		expect(get(editing).drawings[0]).toMatchObject({ points: resized, style });
		expect(adapter.updates).toEqual([]);
		adapter.creations[0].resolve(drawing);
		await creating;
		expect(get(editing)).toMatchObject({
			selectedDrawingId: drawing.id,
			settingsDrawingId: drawing.id
		});
		expect(get(editing).drawings[0]).toMatchObject({
			id: drawing.id,
			points: resized,
			style
		});
		expect(adapter.updates[0]).toMatchObject({
			id: drawing.id,
			patch: { points: moved }
		});
		adapter.updates[0].result.resolve({ ...drawing, points: moved });
		await move;
		expect(adapter.updates[1]).toMatchObject({
			id: drawing.id,
			patch: { points: resized }
		});
		adapter.updates[1].result.resolve({ ...drawing, points: resized });
		await resize;
		editing.closeSettings();
		expect(adapter.updates[2]).toMatchObject({
			id: drawing.id,
			patch: { style }
		});
		adapter.updates[2].result.resolve({
			...drawing,
			points: resized,
			style
		} as Drawing);
		await Promise.resolve();
		expect(get(editing).drawings[0]).toMatchObject({ points: resized, style });
	}
);

it.each([rectangle, fibonacci])(
	'discards queued actions on creation failure without retrying $type',
	async (drawing) => {
		vi.useFakeTimers();
		try {
			const adapter = controlledPersistence();
			const editing = createDrawingEditing({
				instrument: drawing.instrument,
				persistence: adapter.persistence,
				storage: null
			});
			const creating = editing.create(drawing);
			const id = get(editing).drawings[0].id;
			editing.select(id);
			editing.openSettings(id);
			const moving = editing.commitPoints(id, [
				{ time: 300, price: 30 },
				{ time: 400, price: 40 }
			]);
			editing.previewStyle(
				id,
				drawing.type === 'rectangle'
					? { ...drawing.style, borderWidth: 3 }
					: { ...drawing.style, lineWidth: 3 }
			);
			adapter.creations[0].reject(new Error('offline'));
			await creating;
			await moving;
			expect(get(editing)).toMatchObject({
				drawings: [],
				selectedDrawingId: null,
				settingsDrawingId: null,
				creationError: 'Unable to create Drawing.'
			});
			await vi.advanceTimersByTimeAsync(3999);
			expect(get(editing).creationError).toBeTruthy();
			await vi.advanceTimersByTimeAsync(1);
			expect(get(editing).creationError).toBeNull();
			expect(adapter.updates).toEqual([]);
			expect(adapter.creations).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	}
);

it.each([rectangle, fibonacci])(
	'keeps creation independent and applies selective update failure after creating $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const other = { ...rectangle, id: 'other' };
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [other],
			persistence: adapter.persistence,
			storage: null
		});
		const creating = editing.create(drawing);
		const id = get(editing).drawings[1].id;
		editing.select(id);
		editing.openSettings(id);
		const style =
			drawing.type === 'rectangle'
				? { ...drawing.style, borderWidth: 3 }
				: { ...drawing.style, lineWidth: 3 };
		const styling = editing.commitStyle(id, style);
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const moving = editing.commitPoints(id, points);
		editing.select(other.id);
		editing.openSettings(other.id);
		const independent = editing.commitPoints(other.id, points);
		expect(adapter.updates[0]).toMatchObject({
			id: other.id,
			patch: { points }
		});
		adapter.updates[0].result.resolve({ ...other, points });
		await independent;
		adapter.creations[0].resolve(drawing);
		await creating;
		expect(get(editing)).toMatchObject({
			selectedDrawingId: other.id,
			settingsDrawingId: other.id
		});
		expect(adapter.updates[1]).toMatchObject({
			id: drawing.id,
			patch: { style }
		});
		adapter.updates[1].result.reject(new Error('offline'));
		await styling;
		expect(get(editing).drawings[1]).toMatchObject({
			style: drawing.style,
			points
		});
		expect(get(editing).updateError).toBeTruthy();
		expect(adapter.updates[2]).toMatchObject({
			id: drawing.id,
			patch: { points }
		});
		adapter.updates[2].result.resolve({ ...drawing, points });
		await moving;
		expect(get(editing).drawings[1]).toMatchObject({
			style: drawing.style,
			points
		});
	}
);

it('holds updates when a controlled-list creation callback has not supplied a saved identity', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		storage: null,
		persistence: { ...adapter.persistence, create: async () => {} }
	});
	const creating = editing.create(rectangle);
	const id = get(editing).drawings[0].id;
	void editing.commitPoints(id, [
		{ time: 300, price: 30 },
		{ time: 400, price: 40 }
	]);
	await creating;
	void editing.commitStyle(id, { ...rectangle.style, borderWidth: 3 });
	expect(adapter.updates).toEqual([]);
});

it.each([true, false])(
	'waits for an active update (%s success), discards queued edits and restores only confirmed state',
	async (success) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			drawings: [rectangle, fibonacci],
			persistence: adapter.persistence,
			storage: null
		});
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const saving = editing.commitPoints(rectangle.id, points);
		const queued = editing.commitStyle(rectangle.id, {
			...rectangle.style,
			borderWidth: 3
		});
		editing.previewStyle(rectangle.id, {
			...rectangle.style,
			fillOpacity: 0.4
		});
		editing.select(rectangle.id);
		const deleting = editing.delete(rectangle.id);
		editing.select(null);
		editing.closeSettings();
		expect(get(editing).drawings).toEqual([fibonacci]);
		expect(adapter.deletions).toEqual([]);
		const independent = editing.commitPoints(fibonacci.id, points);
		adapter.updates[1].result.resolve({ ...fibonacci, points });
		await independent;
		if (success) adapter.updates[0].result.resolve({ ...rectangle, points });
		else adapter.updates[0].result.reject(new Error('offline'));
		await saving;
		await queued;
		expect(get(editing).drawings).toEqual([{ ...fibonacci, points }]);
		expect(adapter.updates).toHaveLength(2);
		expect(adapter.deletions[0].id).toBe(rectangle.id);
		adapter.deletions[0].result.reject(new Error('offline'));
		await deleting;
		expect(get(editing)).toMatchObject({
			drawings: [success ? { ...rectangle, points } : rectangle, { ...fibonacci, points }],
			selectedDrawingId: null,
			deletionError: 'Unable to delete Drawing.'
		});
	}
);

it.each([rectangle, fibonacci])(
	'discards debounce on deletion and reports a brief error without retrying $type',
	async (drawing) => {
		vi.useFakeTimers();
		try {
			const adapter = controlledPersistence();
			const editing = createDrawingEditing({
				instrument: drawing.instrument,
				drawings: [drawing],
				persistence: adapter.persistence,
				storage: null
			});
			editing.select(drawing.id);
			editing.previewStyle(
				drawing.id,
				drawing.type === 'rectangle'
					? { ...drawing.style, borderWidth: 3 }
					: { ...drawing.style, lineWidth: 3 }
			);
			const deleting = editing.delete(drawing.id);
			editing.select(null);
			editing.closeSettings();
			await vi.advanceTimersByTimeAsync(150);
			expect(adapter.updates).toEqual([]);
			adapter.deletions[0].result.reject(new Error('offline'));
			await deleting;
			expect(get(editing)).toMatchObject({
				drawings: [drawing],
				selectedDrawingId: null,
				deletionError: 'Unable to delete Drawing.'
			});
			await vi.advanceTimersByTimeAsync(4000);
			expect(get(editing).deletionError).toBeNull();
			expect(adapter.deletions).toHaveLength(1);
			editing.select(drawing.id);
			const retry = editing.delete(drawing.id);
			adapter.deletions[1].result.resolve();
			await retry;
			expect(get(editing).drawings).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	}
);

it.each([true, false])(
	'keeps deletion hidden during creation (%s success) and never transports temporary identities',
	async (success) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			persistence: adapter.persistence,
			storage: null
		});
		const snapshots: Drawing[][] = [];
		const creating = editing.create(rectangle);
		const id = get(editing).drawings[0].id;
		editing.select(id);
		const queued = editing.commitStyle(id, {
			...rectangle.style,
			borderWidth: 3
		});
		const deleting = editing.delete(id);
		const unsubscribe = editing.subscribe((state) => snapshots.push(state.drawings));
		expect(get(editing).selectedDrawingId).toBeNull();
		expect(adapter.deletions).toEqual([]);
		await queued;
		if (success) adapter.creations[0].resolve(rectangle);
		else adapter.creations[0].reject(new Error('offline'));
		await creating;
		expect(adapter.updates).toEqual([]);
		if (success) {
			expect(adapter.deletions.map((d) => d.id)).toEqual(['saved']);
			adapter.deletions[0].result.resolve();
		} else {
			expect(adapter.deletions).toEqual([]);
			expect(get(editing).creationError).toBe('Unable to create Drawing.');
		}
		await deleting;
		expect(snapshots.every((drawings) => drawings.length === 0)).toBe(true);
		unsubscribe();
	}
);

it('treats idempotent IPC deletion of an already absent Drawing as success', async () => {
	const { createIpcDrawingPersistence } = await import('#lib/ipc/client.ts');
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		persistence: createIpcDrawingPersistence(() => Promise.resolve(null as never)),
		storage: null
	});
	editing.select(rectangle.id);
	await editing.delete(rectangle.id);
	expect(get(editing)).toMatchObject({
		drawings: [],
		selectedDrawingId: null,
		deletionError: null
	});
});

it('restores a newly saved Drawing under its saved identity if deletion fails after creation', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: fibonacci.instrument,
		persistence: adapter.persistence,
		storage: null
	});
	const creating = editing.create(fibonacci);
	const id = get(editing).drawings[0].id;
	const queued = editing.commitStyle(id, { ...fibonacci.style, reverse: true });
	const deleting = editing.delete(id);
	adapter.creations[0].resolve(fibonacci);
	await creating;
	await queued;
	adapter.deletions[0].result.reject(new Error('offline'));
	await deleting;
	expect(get(editing)).toMatchObject({
		drawings: [fibonacci],
		selectedDrawingId: null,
		settingsDrawingId: null,
		deletionError: 'Unable to delete Drawing.'
	});
	expect(adapter.updates).toEqual([]);
	editing.select(fibonacci.id);
	const retry = editing.delete(fibonacci.id);
	adapter.deletions[1].result.resolve();
	await retry;
	expect(get(editing).drawings).toEqual([]);
});

it('retains queued updates across A to B to A and reconciles a load begun before completion', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		persistence: adapter.persistence,
		storage: null
	});
	const points: Drawing['points'] = [
		{ time: 300, price: 30 },
		{ time: 400, price: 40 }
	];
	const saving = editing.commitPoints(rectangle.id, points);
	editing.select(rectangle.id);
	editing.openSettings(rectangle.id);
	const away = editing.loadInstrument('KRAKEN:ETH/USD');
	expect(get(editing)).toMatchObject({
		instrument: 'KRAKEN:ETH/USD',
		drawings: [],
		selectedDrawingId: null,
		settingsDrawingId: null
	});
	const returning = editing.loadInstrument(rectangle.instrument);
	expect(get(editing).drawings[0].points).toEqual(points);
	adapter.updates[0].result.resolve({ ...rectangle, points });
	await saving;
	adapter.loads[1].result.resolve([rectangle]);
	await returning;
	adapter.loads[0].result.resolve([{ ...rectangle, id: 'eth', instrument: 'KRAKEN:ETH/USD' }]);
	await away;
	expect(get(editing)).toMatchObject({
		instrument: rectangle.instrument,
		drawings: [{ ...rectangle, points }],
		selectedDrawingId: null,
		settingsDrawingId: null
	});
});

it.each([rectangle, fibonacci])(
	'retains creation and style debounce under the original Pair for $type',
	async (drawing) => {
		vi.useFakeTimers();
		try {
			const adapter = controlledPersistence();
			const editing = createDrawingEditing({
				instrument: drawing.instrument,
				persistence: adapter.persistence,
				storage: null
			});
			const creating = editing.create(drawing);
			const id = get(editing).drawings[0].id;
			const style =
				drawing.type === 'rectangle'
					? { ...drawing.style, borderWidth: 3 }
					: { ...drawing.style, lineWidth: 3 };
			editing.previewStyle(id, style);
			const away = editing.loadInstrument('KRAKEN:ETH/USD');
			adapter.loads[0].result.resolve([]);
			await away;
			await vi.advanceTimersByTimeAsync(150);
			expect(adapter.updates).toEqual([]);
			adapter.creations[0].resolve(drawing);
			await creating;
			expect(get(editing).drawings).toEqual([]);
			expect(adapter.updates[0]).toMatchObject({
				id: drawing.id,
				patch: { style }
			});
			const returning = editing.loadInstrument(drawing.instrument);
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0]).toMatchObject({ id: drawing.id, style });
			adapter.updates[0].result.resolve({ ...drawing, style } as Drawing);
			await Promise.resolve();
			adapter.loads[1].result.resolve([drawing]);
			await returning;
			expect(get(editing).drawings).toHaveLength(1);
			expect(get(editing).drawings[0]).toMatchObject({ id: drawing.id, style });
		} finally {
			vi.useRealTimers();
		}
	}
);

it.each([true, false])(
	'reconciles deletion completed during absence (success %s) with an earlier load',
	async (success) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			drawings: [rectangle],
			persistence: adapter.persistence,
			storage: null
		});
		const deleting = editing.delete(rectangle.id);
		const returning = editing.loadInstrument(rectangle.instrument);
		const away = editing.loadInstrument('KRAKEN:ETH/USD');
		adapter.loads[1].result.resolve([{ ...fibonacci, instrument: 'KRAKEN:ETH/USD' }]);
		await away;
		if (success) adapter.deletions[0].result.resolve();
		else adapter.deletions[0].result.reject(new Error('offline'));
		await deleting;
		expect(get(editing).drawings).toEqual([{ ...fibonacci, instrument: 'KRAKEN:ETH/USD' }]);
		adapter.loads[0].result.resolve([rectangle]);
		await returning;
		const back = editing.loadInstrument(rectangle.instrument);
		expect(get(editing)).toMatchObject({
			drawings: success ? [] : [rectangle],
			selectedDrawingId: null
		});
		adapter.loads[2].result.reject(new Error('offline'));
		await back;
		expect(get(editing).drawings).toEqual(success ? [] : [rectangle]);
	}
);

it.each([rectangle, fibonacci])(
	'keeps pending creation and deletion during return loads, then rolls back failures for $type',
	async (drawing) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: drawing.instrument,
			drawings: [drawing],
			persistence: adapter.persistence,
			storage: null
		});
		const creating = editing.create(drawing);
		const id = get(editing).drawings[1].id;
		const deleting = editing.delete(drawing.id);
		const away = editing.loadInstrument('KRAKEN:ETH/USD');
		adapter.loads[0].result.resolve([]);
		await away;
		const returning = editing.loadInstrument(drawing.instrument);
		adapter.loads[1].result.resolve([drawing]);
		await returning;
		expect(get(editing).drawings.map((d) => d.id)).toEqual([id]);
		const again = editing.loadInstrument('KRAKEN:ETH/USD');
		adapter.loads[2].result.resolve([]);
		await again;
		adapter.creations[0].reject(new Error('offline'));
		adapter.deletions[0].result.reject(new Error('offline'));
		await creating;
		await deleting;
		expect(get(editing)).toMatchObject({
			drawings: [],
			creationError: null,
			deletionError: null
		});
		const back = editing.loadInstrument(drawing.instrument);
		expect(get(editing).drawings).toEqual([drawing]);
		adapter.loads[3].result.reject(new Error('offline'));
		await back;
	}
);

it('retains selective failure rollback and debounce that expires while another Pair is displayed', async () => {
	vi.useFakeTimers();
	try {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			drawings: [rectangle],
			persistence: adapter.persistence,
			storage: null
		});
		const failed = editing.commitStyle(rectangle.id, {
			...rectangle.style,
			borderWidth: 3
		});
		const points: Drawing['points'] = [
			{ time: 300, price: 30 },
			{ time: 400, price: 40 }
		];
		const moved = editing.commitPoints(rectangle.id, points);
		editing.previewStyle(rectangle.id, {
			...rectangle.style,
			borderWidth: 3,
			fillOpacity: 0.4
		});
		const away = editing.loadInstrument('KRAKEN:ETH/USD');
		adapter.loads[0].result.resolve([]);
		await away;
		await vi.advanceTimersByTimeAsync(150);
		adapter.updates[0].result.reject(new Error('offline'));
		await failed;
		expect(get(editing).drawings).toEqual([]);
		adapter.updates[1].result.resolve({ ...rectangle, points });
		await moved;
		expect(adapter.updates[2].patch).toEqual({
			style: { ...rectangle.style, fillOpacity: 0.4 }
		});
		const returning = editing.loadInstrument(rectangle.instrument);
		adapter.updates[2].result.resolve({
			...rectangle,
			points,
			style: { ...rectangle.style, fillOpacity: 0.4 }
		});
		await Promise.resolve();
		adapter.loads[1].result.resolve([rectangle]);
		await returning;
		expect(get(editing).drawings[0]).toMatchObject({
			points,
			style: { ...rectangle.style, fillOpacity: 0.4 }
		});
	} finally {
		vi.useRealTimers();
	}
});

it('ignores an earlier same-Pair load that resolves after a newer visit', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		persistence: adapter.persistence,
		storage: null
	});
	const old = editing.loadInstrument(rectangle.instrument);
	const away = editing.loadInstrument('KRAKEN:ETH/USD');
	const latest = editing.loadInstrument(rectangle.instrument);
	adapter.loads[2].result.resolve([fibonacci]);
	await latest;
	adapter.loads[0].result.resolve([rectangle]);
	adapter.loads[1].result.reject(new Error('offline'));
	await old;
	await away;
	expect(get(editing)).toMatchObject({
		instrument: rectangle.instrument,
		drawings: [fibonacci]
	});
});

it('does not duplicate a pending creation whose saved row arrives in a load before its identity response', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		persistence: adapter.persistence,
		storage: null
	});
	const creating = editing.create(rectangle);
	const returning = editing.loadInstrument(rectangle.instrument);
	adapter.loads[0].result.resolve([rectangle, fibonacci]);
	await returning;
	expect(get(editing).drawings).toHaveLength(1);
	adapter.creations[0].resolve(rectangle);
	await creating;
	expect(get(editing).drawings).toHaveLength(2);
	expect(
		get(editing)
			.drawings.map((d) => d.id)
			.sort()
	).toEqual(['fibonacci', 'saved']);
});

it.each(['color', 'enabled'] as const)(
	'rolls back a failed Fibonacci ratio without resubmitting it with an independent level %s edit',
	async (setting) => {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: fibonacci.instrument,
			drawings: [fibonacci],
			persistence: adapter.persistence,
			storage: null
		});
		const ratioEdit = structuredClone(fibonacci.style);
		ratioEdit.levels[1].ratio = 0.25;
		const later = structuredClone(ratioEdit);
		const expected = structuredClone(fibonacci.style);
		if (setting === 'color') {
			later.levels[2].color = expected.levels[2].color = '#abcdef';
		} else {
			later.levels[2].enabled = expected.levels[2].enabled = false;
		}
		const first = editing.commitStyle(fibonacci.id, ratioEdit);
		const second = editing.commitStyle(fibonacci.id, later);
		adapter.updates[0].result.reject(new Error('offline'));
		await first;
		expect(get(editing).drawings[0].style).toEqual(expected);
		expect(adapter.updates[1].patch).toEqual({ style: expected });
		adapter.updates[1].result.resolve({ ...fibonacci, style: expected });
		await second;
		expect(get(editing).drawings[0].style).toEqual(expected);
	}
);

it('surfaces loadError on failed first load and failed refresh while retaining known Drawings, and clears on retry or instrument switch', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		persistence: adapter.persistence,
		storage: null
	});

	// Failed first load exposes error instead of silently claiming empty success
	const firstLoad = editing.loadInstrument(rectangle.instrument);
	adapter.loads[0].result.reject(new Error('Local storage operation failed.'));
	await firstLoad;
	expect(get(editing)).toMatchObject({
		drawings: [],
		loadError: 'Local storage operation failed.'
	});

	// Successful retry loads Drawings and clears loadError
	const retryLoad = editing.loadInstrument(rectangle.instrument);
	expect(get(editing).loadError).toBeNull();
	adapter.loads[1].result.resolve([rectangle]);
	await retryLoad;
	expect(get(editing)).toMatchObject({
		drawings: [rectangle],
		loadError: null
	});

	// Failed refresh preserves known Drawings and exposes error
	const refresh = editing.loadInstrument(rectangle.instrument);
	adapter.loads[2].result.reject(new Error('Database busy'));
	await refresh;
	expect(get(editing)).toMatchObject({
		drawings: [rectangle],
		loadError: 'Database busy'
	});

	// Switching instrument clears previous loadError; obsolete rejection cannot surface on active instrument
	const ethLoad = editing.loadInstrument('KRAKEN:ETH/USD');
	expect(get(editing).loadError).toBeNull();
	const btcObsolete = editing.loadInstrument(rectangle.instrument);
	const ethLatest = editing.loadInstrument('KRAKEN:ETH/USD');
	adapter.loads[3].result.reject(new Error('obsolete eth error'));
	adapter.loads[4].result.reject(new Error('obsolete btc error'));
	adapter.loads[5].result.resolve([]);
	await Promise.all([ethLoad, btcObsolete, ethLatest]);
	expect(get(editing)).toMatchObject({
		instrument: 'KRAKEN:ETH/USD',
		drawings: [],
		loadError: null
	});
});

it('drainPendingWrites flushes debounced preview edits and awaits in-flight creates, updates, and deletes', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		persistence: adapter.persistence,
		storage: null
	});

	// Debounced preview edit (would normally wait 150ms)
	const updatedStyle = { ...rectangle.style, borderWidth: 4 };
	editing.previewStyle(rectangle.id, updatedStyle);
	expect(adapter.updates).toHaveLength(0);

	// In-flight create
	const createdPromise = editing.create({
		type: 'fibonacci_retracement',
		points: fibonacci.points,
		style: fibonacci.style
	});
	expect(adapter.creations).toHaveLength(1);

	const drainPromise = editing.drainPendingWrites();
	// Preview edit was flushed immediately without waiting for debounce timer
	expect(adapter.updates).toHaveLength(1);
	expect(adapter.updates[0].patch).toEqual({ style: updatedStyle });

	let settled = false;
	void drainPromise.then(() => {
		settled = true;
	});
	await Promise.resolve();
	expect(settled).toBe(false);

	adapter.updates[0].result.resolve({ ...rectangle, style: updatedStyle });
	await Promise.resolve();
	expect(settled).toBe(false);

	adapter.creations[0].resolve(fibonacci);
	await createdPromise;
	await expect(drainPromise).resolves.toEqual({ ok: true, error: null });
});

it('drainPendingWrites reports write failures and never blindly replays uncertain mutations on retry', async () => {
	const adapter = controlledPersistence();
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		persistence: adapter.persistence,
		storage: null
	});

	const updatedStyle = { ...rectangle.style, borderWidth: 4 };
	const updatePromise = editing.commitStyle(rectangle.id, updatedStyle);
	expect(adapter.updates).toHaveLength(1);

	const drain = editing.drainPendingWrites();
	adapter.updates[0].result.reject(new Error('SQLite disk I/O error'));
	await updatePromise;

	await expect(drain).resolves.toEqual({
		ok: false,
		error: 'Unable to save Drawing changes.'
	});

	// Retrying drain does NOT blindly re-invoke persistence.update, and still surfaces the unresolved failure
	await expect(editing.drainPendingWrites()).resolves.toEqual({
		ok: false,
		error: 'Unable to save Drawing changes.'
	});
	expect(adapter.updates).toHaveLength(1);

	// Cancelling close clears the transient drain error so future closes are unblocked
	editing.clearDrainError();
	await expect(editing.drainPendingWrites()).resolves.toEqual({
		ok: true,
		error: null
	});
	expect(adapter.updates).toHaveLength(1);
});

it('dispose cancels pending debounce and error timers idempotently', async () => {
	vi.useFakeTimers();
	try {
		const adapter = controlledPersistence();
		const editing = createDrawingEditing({
			instrument: rectangle.instrument,
			drawings: [rectangle],
			persistence: adapter.persistence,
			storage: null
		});

		editing.previewStyle(rectangle.id, { ...rectangle.style, borderWidth: 4 });
		editing.dispose();
		editing.dispose();

		await vi.advanceTimersByTimeAsync(500);
		expect(adapter.updates).toHaveLength(0);
	} finally {
		vi.useRealTimers();
	}
});

it('holds opacity previews through pauses until release, including drawing defaults', async () => {
	const update = vi.fn(async () => {});
	const defaults = vi.fn();
	const schedule = vi.fn(() => () => {});
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		onDrawingDefaultsChange: defaults,
		scheduler: { schedule },
		persistence: { create: async () => {}, delete: async () => {}, update }
	});
	const style = { ...rectangle.style, fillOpacity: 0.027 };
	editing.previewStyle(rectangle.id, style, true);
	expect(get(editing).drawings[0].style).toEqual(style);
	expect(schedule).not.toHaveBeenCalled();
	expect(defaults).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
	await editing.commitStyle(rectangle.id, style);
	expect(defaults).toHaveBeenCalledOnce();
	expect(update).toHaveBeenCalledExactlyOnceWith(rectangle.id, { style });
});

it('retains an independent Drawing clipboard and advances only successful paste offsets', async () => {
	let createCount = 0;
	const create = vi.fn((input: Parameters<DrawingPersistence['create']>[0]) => {
		createCount += 1;
		return Promise.resolve({
			...rectangle,
			...input,
			id: `copy-${createCount}`,
			createdAt: createCount,
			updatedAt: createCount
		});
	});
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: { create, delete: async () => {}, update: async () => {} }
	});
	editing.select(rectangle.id);
	expect(editing.copySelected()).toBe(true);
	const copiedStyle = { ...rectangle.style, borderColor: '#ff0000' };
	editing.previewStyle(rectangle.id, copiedStyle);

	const offsets: number[] = [];
	const translate = (snapshot: DrawingDraft, offset: number) => {
		offsets.push(offset);
		return snapshot;
	};
	await editing.paste(translate);
	await editing.paste(translate);

	expect(offsets).toEqual([20, 40]);
	expect(create).toHaveBeenNthCalledWith(
		1,
		expect.objectContaining({
			instrument: rectangle.instrument,
			style: rectangle.style
		})
	);
	expect(get(editing).selectedDrawingId).toBe('copy-2');

	expect(editing.copySelected()).toBe(true);
	await editing.paste(translate);
	expect(offsets).toEqual([20, 40, 20]);
});

it('preserves a Drawing clipboard and previous selection when paste fails or changes Instrument', async () => {
	const create = vi
		.fn<DrawingPersistence['create']>()
		.mockRejectedValueOnce(new Error('save failed'))
		.mockResolvedValue({
			...rectangle,
			id: 'copy-1',
			createdAt: 2,
			updatedAt: 2
		});
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: { create, delete: async () => {}, update: async () => {} }
	});
	editing.select(rectangle.id);
	editing.copySelected();
	const offsets: number[] = [];
	const translate = (snapshot: DrawingDraft, offset: number) => {
		offsets.push(offset);
		return snapshot;
	};

	editing.replace('KRAKEN:ETH/USD', []);
	expect(editing.canPaste()).toBe(false);
	editing.replace(rectangle.instrument, [rectangle]);
	editing.select(rectangle.id);
	expect(editing.canPaste()).toBe(false);
	editing.copySelected();
	expect(await editing.paste(translate)).toBeNull();
	expect(get(editing).selectedDrawingId).toBe(rectangle.id);
	expect(await editing.paste(translate)).toBe('copy-1');
	expect(offsets).toEqual([20, 20]);
});

it('protects locked Drawings and rolls back an optimistic Drawing Lock failure', async () => {
	let fail!: (error: Error) => void;
	const update = vi.fn(
		() =>
			new Promise<void>((_, reject) => {
				fail = reject;
			})
	);
	const remove = vi.fn(async () => {});
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: { create: async () => {}, update, delete: remove }
	});
	const saving = editing.toggleLock(rectangle.id);
	expect(get(editing).drawings[0].locked).toBe(true);
	editing.previewStyle(rectangle.id, { ...rectangle.style, fillOpacity: 0.9 });
	await editing.commitPoints(rectangle.id, [
		{ time: 300, price: 30 },
		{ time: 400, price: 40 }
	]);
	await editing.delete(rectangle.id);
	expect(get(editing).drawings[0].style).toEqual(rectangle.style);
	expect(remove).not.toHaveBeenCalled();
	fail(new Error('disk full'));
	await saving;
	expect(get(editing).drawings[0].locked).toBe(false);
	expect(get(editing).updateError).toContain('Unable to save');
	editing.dispose();
});

it('keeps individual locks through global protection and creates unlocked Drawing Copies', async () => {
	const input = { ...rectangle, locked: true };
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [input],
		storage: null,
		persistence: {
			create: async () => {},
			update: async () => {},
			delete: async () => {}
		}
	});
	editing.select(input.id);
	editing.setLockAllDrawings(true);
	await editing.toggleLock(input.id);
	expect(get(editing).drawings[0].locked).toBe(true);
	expect(editing.copySelected()).toBe(true);
	const id = await editing.paste((draft) => draft);
	expect(get(editing).drawings.find((d) => d.id === id)?.locked).toBe(false);
	expect(editing.isLocked(id!)).toBe(true);
	editing.setLockAllDrawings(false);
	expect(editing.isLocked(id!)).toBe(false);
	expect(editing.isLocked(input.id)).toBe(true);
	editing.dispose();
});

it('owns drag previews and cancels them without persistence when protected', () => {
	const update = vi.fn(() => Promise.resolve());
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: { create: async () => {}, update, delete: async () => {} }
	});
	editing.beginDrag(rectangle.id);
	editing.previewPoints(rectangle.id, [
		{ time: 100, price: 12 },
		{ time: 200, price: 22 }
	]);
	expect(get(editing).drawings[0].points[0].price).toBe(12);
	editing.setLockAllDrawings(true);
	expect(get(editing).drawings[0].points).toEqual(rectangle.points);
	expect(update).not.toHaveBeenCalled();
});

it('publishes isolated read-only snapshots and cancels previews when changing tools or Instrument', () => {
	const update = vi.fn(async () => {});
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: { create: async () => {}, update, delete: async () => {} }
	});
	const before = get(editing);
	editing.beginDrag(rectangle.id);
	editing.previewPoints(rectangle.id, [
		{ time: 100, price: 11 },
		{ time: 200, price: 21 }
	]);
	expect(before.drawings[0].points).toEqual(rectangle.points);
	expect(Object.isFrozen(get(editing).drawings[0].points[0])).toBe(true);
	editing.setActiveTool('ray');
	expect(get(editing)).toMatchObject({
		activeTool: 'ray',
		dragDrawing: null,
		drawings: [rectangle]
	});
	editing.previewCreation({
		type: 'ray',
		points: rectangle.points,
		style: { color: '#ffffff', opacity: 1, lineWidth: 1, lineStyle: 'solid' }
	});
	editing.replace('KRAKEN:ETH/USD', []);
	expect(get(editing)).toMatchObject({ activeTool: 'pointer', draftDrawing: null, drawings: [] });
	expect(update).not.toHaveBeenCalled();
});

it('remaps the active drag with a temporary identity and discards it before deletion subscribers run', async () => {
	let finish!: (value: Drawing) => void;
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		storage: null,
		persistence: {
			create: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
			update: async () => {},
			delete: async () => {}
		}
	});
	const creating = editing.create({
		type: rectangle.type,
		points: rectangle.points,
		style: rectangle.style
	});
	const id = get(editing).selectedDrawingId!;
	editing.beginDrag(id);
	editing.previewPoints(id, [
		{ time: 100, price: 15 },
		{ time: 200, price: 25 }
	]);
	finish(rectangle);
	await creating;
	expect(get(editing)).toMatchObject({
		selectedDrawingId: rectangle.id,
		dragDrawing: { id: rectangle.id }
	});
	const observations: unknown[] = [];
	const stop = editing.subscribe((state) => {
		if (state.selectedDrawingId === null)
			observations.push({ preview: state.dragDrawing, drawings: state.drawings });
	});
	await editing.delete(rectangle.id);
	stop();
	expect(observations.length).toBeGreaterThan(0);
	expect(
		observations.every(
			(value) => JSON.stringify(value) === JSON.stringify({ preview: null, drawings: [] })
		)
	).toBe(true);
});

it('ignores a paste completion after leaving and returning to its Instrument session', async () => {
	let finish!: (value: Drawing) => void;
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: {
			create: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
			update: async () => {},
			delete: async () => {}
		}
	});
	editing.select(rectangle.id);
	editing.copySelected();
	const pasted = editing.paste((draft) => draft);
	editing.replace('KRAKEN:ETH/USD', []);
	editing.replace(rectangle.instrument, [rectangle]);
	editing.select(rectangle.id);
	finish({ ...rectangle, id: 'copy' });
	expect(await pasted).toBeNull();
	expect(get(editing).selectedDrawingId).toBe(rectangle.id);
	expect(editing.canPaste()).toBe(false);
});

it('commits drag geometry without publishing the cancelled geometry between preview and save', async () => {
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: {
			create: () => Promise.resolve(rectangle),
			update: (_id, patch) => Promise.resolve({ ...rectangle, ...patch } as Drawing),
			delete: () => Promise.resolve()
		}
	});
	const points: Drawing['points'] = [
		{ time: 100, price: 15 },
		{ time: 200, price: 25 }
	];
	editing.beginDrag(rectangle.id);
	editing.previewPoints(rectangle.id, points);
	const observed: Drawing['points'][] = [];
	const stop = editing.subscribe((state) => observed.push(state.drawings[0].points));
	await editing.commitPoints(rectangle.id, points);
	stop();
	expect(observed.length).toBeGreaterThan(1);
	expect(observed.every((value) => value[0].price === 15 && value[1]?.price === 25)).toBe(true);
	expect(get(editing).dragDrawing).toBeNull();
});

it('remaps a currently selected temporary Drawing after returning to its Instrument', async () => {
	let finish!: (value: Drawing) => void;
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		storage: null,
		persistence: {
			create: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
			update: () => Promise.resolve(),
			delete: () => Promise.resolve()
		}
	});
	const creating = editing.create({
		type: rectangle.type,
		points: rectangle.points,
		style: rectangle.style
	});
	const temp = get(editing).drawings[0];
	editing.replace('KRAKEN:ETH/USD', []);
	editing.replace(rectangle.instrument, [temp]);
	editing.select(temp.id);
	finish(rectangle);
	await creating;
	expect(get(editing).selectedDrawingId).toBe(rectangle.id);
	expect(get(editing).drawings.map((d) => d.id)).toEqual([rectangle.id]);
});

it('flushes deferred settings and closes selection when switching Drawing tools', async () => {
	const patches: UpdateDrawingInput[] = [];
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: {
			create: () => Promise.resolve(rectangle),
			update: (_id, patch) => {
				patches.push(patch);
				return Promise.resolve({ ...rectangle, ...patch } as Drawing);
			},
			delete: () => Promise.resolve()
		}
	});
	editing.select(rectangle.id);
	editing.openSettings(rectangle.id);
	editing.previewStyle(rectangle.id, { ...DEFAULT_RECTANGLE_STYLE, fillOpacity: 0.6 }, true);
	editing.setActiveTool('ray');
	await editing.drainPendingWrites();
	expect(patches).toEqual([{ style: { ...DEFAULT_RECTANGLE_STYLE, fillOpacity: 0.6 } }]);
	expect(get(editing)).toMatchObject({
		selectedDrawingId: null,
		settingsDrawingId: null,
		activeTool: 'ray'
	});
});

it('keeps paste offsets distinct when an older overlapping save fails', async () => {
	const completions: { resolve: (drawing: Drawing) => void; reject: () => void }[] = [];
	const editing = createDrawingEditing({
		instrument: rectangle.instrument,
		drawings: [rectangle],
		storage: null,
		persistence: {
			create: () => new Promise((resolve, reject) => completions.push({ resolve, reject })),
			update: () => Promise.resolve(),
			delete: () => Promise.resolve()
		}
	});
	editing.select(rectangle.id);
	editing.copySelected();
	const offsets: number[] = [];
	const translate = (draft: DrawingDraft, offset: number) => {
		offsets.push(offset);
		return draft;
	};
	const first = editing.paste(translate);
	const second = editing.paste(translate);
	completions[1].resolve({ ...rectangle, id: 'second' });
	await second;
	completions[0].reject();
	await first;
	const third = editing.paste(translate);
	completions[2].resolve({ ...rectangle, id: 'third' });
	await third;
	expect(offsets).toEqual([20, 40, 60]);
});

it('canonicalizes Chart Expression identity across create and loadInstrument while isolating distinct selections', async () => {
	const store = new Map<string, Drawing[]>();
	const loadedKeys: string[] = [];
	const createdKeys: string[] = [];
	let seq = 0;

	const editing = createDrawingEditing({
		instrument: '((kraken:btc/usd  *  3) / 2)',
		storage: null,
		persistence: {
			load: (instrument) => {
				loadedKeys.push(instrument);
				return Promise.resolve(structuredClone(store.get(instrument) ?? []));
			},
			create: (input) => {
				createdKeys.push(input.instrument);
				const saved: Drawing = {
					...input,
					locked: input.locked ?? false,
					id: `saved-${++seq}`,
					createdAt: seq,
					updatedAt: seq
				};
				store.set(input.instrument, [...(store.get(input.instrument) ?? []), saved]);
				return Promise.resolve(saved);
			},
			update: () => Promise.resolve(),
			delete: () => Promise.resolve()
		}
	});

	expect(get(editing).instrument).toBe('KRAKEN:BTC/USD * 3 / 2');

	await editing.create({
		type: 'rectangle',
		points: rectangle.points,
		style: DEFAULT_RECTANGLE_STYLE
	});
	expect(createdKeys).toEqual(['KRAKEN:BTC/USD * 3 / 2']);
	expect(get(editing).drawings).toHaveLength(1);

	// Equivalent spelling resolves to the same canonical key and retains the Drawing
	await editing.loadInstrument('kraken:btc/usd*3/2');
	expect(get(editing).instrument).toBe('KRAKEN:BTC/USD * 3 / 2');
	expect(get(editing).drawings).toHaveLength(1);

	// Ordinary Instrument and distinct grouping each have isolated Drawings
	await editing.loadInstrument('KRAKEN:BTC/USD');
	expect(get(editing).drawings).toHaveLength(0);

	await editing.loadInstrument('KRAKEN:BTC/USD * (3 / 2)');
	expect(get(editing).drawings).toHaveLength(0);

	// Switching back via another equivalent spelling restores the original Chart Expression Drawing
	await editing.loadInstrument('((KRAKEN:BTC-USD * 3) / 2)');
	expect(get(editing).instrument).toBe('KRAKEN:BTC/USD * 3 / 2');
	expect(get(editing).drawings).toHaveLength(1);
	expect(loadedKeys).toEqual([
		'KRAKEN:BTC/USD * 3 / 2',
		'KRAKEN:BTC/USD',
		'KRAKEN:BTC/USD * (3 / 2)',
		'KRAKEN:BTC/USD * 3 / 2'
	]);
});
