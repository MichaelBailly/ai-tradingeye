import { writable } from 'svelte/store';
import {
	loadDefaultRectangleStyle,
	loadDefaultFibonacciStyle,
	saveDefaultDrawingStyle
} from '#lib/chart/preferences.ts';
import type {
	CreateDrawingInput,
	Drawing,
	DrawingDraft,
	DrawingPoint,
	FibonacciLevel,
	FibonacciRetracementStyle,
	RectangleStyle,
	UpdateDrawingInput
} from '#lib/types/drawings.ts';
import type { StorageLike } from '#lib/chart/preferences.ts';
import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';

/** A void result supports controlled-list hosts using the chart callback adapter. */
export interface DrawingPersistence {
	load?(pair: string, signal?: AbortSignal): Promise<Drawing[]>;
	create(input: CreateDrawingInput): Promise<Drawing | void>;
	update(id: string, patch: UpdateDrawingInput): Promise<Drawing | void>;
	delete(id: string): Promise<void>;
}

type DrawingIntent =
	| { kind: 'points'; index: 0 | 1; fields: Partial<DrawingPoint> }
	| { kind: 'rectangleStyle'; fields: Partial<RectangleStyle> }
	| { kind: 'fibonacciStyle'; fields: Partial<Omit<FibonacciRetracementStyle, 'levels'>> }
	| { kind: 'levels'; levels: FibonacciLevel[] }
	| { kind: 'level'; index: number; fields: Partial<FibonacciLevel> };

function changedFields<T extends object>(
	previous: T,
	next: T,
	keys: readonly (keyof T)[]
): Partial<T> {
	const fields: Partial<T> = {};
	for (const key of keys) if (previous[key] !== next[key]) fields[key] = next[key];
	return fields;
}

function pointIntent(previous: Drawing['points'], next: Drawing['points']): DrawingIntent[] {
	return ([0, 1] as const).flatMap((index) => {
		const fields = changedFields(previous[index], next[index], ['time', 'price']);
		return Object.keys(fields).length ? [{ kind: 'points', index, fields }] : [];
	});
}

function styleIntent(
	previous: Drawing['style'],
	next: Drawing['style'],
	confirmed: Drawing['style'],
	replaceAll = false
): DrawingIntent[] {
	if (replaceAll) {
		if ('borderColor' in next) return [{ kind: 'rectangleStyle', fields: { ...next } }];
		const { levels, ...fields } = next;
		return [
			{ kind: 'fibonacciStyle', fields },
			{ kind: 'levels', levels: levels.map((level) => ({ ...level })) }
		];
	}
	if ('borderColor' in previous && 'borderColor' in next) {
		const fields = changedFields(previous, next, [
			'borderColor',
			'borderOpacity',
			'borderWidth',
			'fillColor',
			'fillOpacity'
		]);
		return Object.keys(fields).length ? [{ kind: 'rectangleStyle', fields }] : [];
	}
	if (!('levels' in previous) || !('levels' in next) || !('levels' in confirmed)) return [];
	const intent: DrawingIntent[] = [];
	const fields = changedFields(previous, next, [
		'useSingleColor',
		'singleColor',
		'lineWidth',
		'backgroundOpacity',
		'showTrendline',
		'showLabels',
		'showPrices',
		'labelFormat',
		'labelAlign',
		'extendLeft',
		'extendRight',
		'reverse'
	]);
	if (Object.keys(fields).length) intent.push({ kind: 'fibonacciStyle', fields });
	if (JSON.stringify(previous.levels) !== JSON.stringify(next.levels)) {
		// Add/remove changes the meaning of indices. Subsequent level edits retain
		// that list, while same-length ratio changes remain independent fields.
		if (
			previous.levels.length !== next.levels.length ||
			previous.levels.length !== confirmed.levels.length
		) {
			intent.push({ kind: 'levels', levels: next.levels.map((level) => ({ ...level })) });
		} else {
			next.levels.forEach((level, index) => {
				const fields = changedFields(previous.levels[index], level, ['ratio', 'enabled', 'color']);
				if (Object.keys(fields).length) intent.push({ kind: 'level', index, fields });
			});
		}
	}
	return intent;
}

function applyIntent(drawing: Drawing, intent: DrawingIntent[]): Drawing {
	const points: Drawing['points'] = [{ ...drawing.points[0] }, { ...drawing.points[1] }];
	const result: Drawing =
		drawing.type === 'rectangle'
			? { ...drawing, points, style: { ...drawing.style } }
			: {
					...drawing,
					points,
					style: { ...drawing.style, levels: drawing.style.levels.map((level) => ({ ...level })) }
				};
	for (const change of intent) {
		switch (change.kind) {
			case 'points':
				Object.assign(result.points[change.index], change.fields);
				break;
			case 'rectangleStyle':
				if (result.type === 'rectangle') Object.assign(result.style, change.fields);
				break;
			case 'fibonacciStyle':
				if (result.type === 'fibonacci_retracement') Object.assign(result.style, change.fields);
				break;
			case 'levels':
				if (result.type === 'fibonacci_retracement')
					result.style.levels = change.levels.map((level) => ({ ...level }));
				break;
			case 'level':
				if (result.type === 'fibonacci_retracement' && result.style.levels[change.index]) {
					Object.assign(result.style.levels[change.index], change.fields);
				}
		}
	}
	return result;
}

/** Open-page Drawing editing. Geometry and transport remain separate. */
export function createDrawingEditing(options: {
	pair: string;
	drawings?: Drawing[];
	persistence: DrawingPersistence;
	storage?: StorageLike | null;
	scheduler?: { schedule(callback: () => void, delay: number): () => void };
}) {
	const state = {
		pair: options.pair,
		drawings: options.drawings ?? [],
		selectedDrawingId: null as string | null,
		settingsDrawingId: null as string | null,
		updateError: null as string | null,
		creationError: null as string | null,
		deletionError: null as string | null,
		identityReplacement: null as { temporaryId: string; savedId: string } | null,
		defaultRectangleStyle: loadDefaultRectangleStyle(options.storage),
		defaultFibonacciStyle: loadDefaultFibonacciStyle(options.storage)
	};
	const store = writable(state);
	const pairs = new Map<string, Drawing[]>([[state.pair, state.drawings]]);
	const revisions = new Map<string, number>();
	const loads = new Map<string, object>();
	const deferredLoads = new Map<string, () => void>();
	let revision = 0;
	function list(pair: string) {
		return pairs.get(pair) ?? [];
	}
	function setList(pair: string, drawings: Drawing[]) {
		pairs.set(pair, drawings);
		if (state.pair === pair) state.drawings = drawings;
	}
	function changed(id: string) {
		revisions.set(id, ++revision);
	}

	type Operation = { intent: DrawingIntent[]; finish: () => void };
	type Updates = {
		pair: string;
		confirmed: Drawing;
		operations: Operation[];
		creating?: boolean;
		deletion?: { index: number; finish: () => void };
	};
	const updates = new Map<string, Updates>();
	let pending: { pair: string; id: string; intent: DrawingIntent[] } | null = null;
	type ErrorKey = 'updateError' | 'creationError' | 'deletionError';
	const errorDismissals: Partial<Record<ErrorKey, () => void>> = {};
	let cancelTimer: (() => void) | null = null;
	const scheduler = options.scheduler ?? {
		schedule(callback: () => void, delay: number) {
			const timer = setTimeout(callback, delay);
			return () => clearTimeout(timer);
		}
	};
	function reportError(key: ErrorKey, message: string) {
		state[key] = message;
		errorDismissals[key]?.();
		errorDismissals[key] = scheduler.schedule(() => {
			state[key] = null;
			delete errorDismissals[key];
			publish();
		}, 4000);
	}
	function visible(drawing: Drawing) {
		const saving = updates.get(drawing.id);
		let result =
			saving?.pair === state.pair
				? saving.operations.reduce((d, op) => applyIntent(d, op.intent), saving.confirmed)
				: drawing;
		if (pending?.id === drawing.id) result = applyIntent(result, pending.intent);
		return result;
	}
	const publish = () => store.set({ ...state, drawings: state.drawings.map(visible) });
	function flush() {
		cancelTimer?.();
		cancelTimer = null;
		if (!pending) return;
		const edit = pending;
		pending = null;
		void enqueue(edit.id, edit.intent, edit.pair);
	}
	function select(id: string | null) {
		if (pending && pending.id !== id) flush();
		state.selectedDrawingId = id;
		if (state.settingsDrawingId !== id) state.settingsDrawingId = null;
		publish();
	}
	function openSettings(id: string) {
		state.settingsDrawingId = id;
		publish();
	}
	function closeSettings() {
		flush();
		state.settingsDrawingId = null;
		publish();
	}
	function rememberStyle(id: string, style: Drawing['style']) {
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return;
		saveDefaultDrawingStyle(drawing, style, options.storage);
		if ('borderColor' in style) state.defaultRectangleStyle = style;
		else state.defaultFibonacciStyle = style;
	}
	function previewStyle(id: string, style: Drawing['style']) {
		rememberStyle(id, style);
		if (pending && pending.id !== id) flush();
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return;
		const intent = styleIntent(
			visible(drawing).style,
			style,
			updates.get(id)?.confirmed.style ?? drawing.style
		);
		pending = { pair: state.pair, id, intent: [...(pending?.intent ?? []), ...intent] };
		cancelTimer?.();
		cancelTimer = scheduler.schedule(flush, 150);
		publish();
	}
	function commitStyle(id: string, style: Drawing['style'], replaceAll = false) {
		rememberStyle(id, style);
		if (pending && pending.id !== id) flush();
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return Promise.resolve();
		const intent = [
			...(pending?.intent ?? []),
			...styleIntent(
				visible(drawing).style,
				style,
				updates.get(id)?.confirmed.style ?? drawing.style,
				replaceAll
			)
		];
		cancelTimer?.();
		cancelTimer = null;
		pending = null;
		return enqueue(id, intent);
	}
	/** Apply a compatible independent snapshot through the usual style save/default lifecycle. */
	function applyTemplate(id: string, template: DrawingTemplate) {
		const drawing = state.drawings.find((drawing) => drawing.id === id);
		if (!drawing || drawing.type !== template.type) return Promise.resolve();
		return commitStyle(id, structuredClone(template.style), true);
	}
	function commitPoints(id: string, points: Drawing['points']) {
		flush();
		const drawing = state.drawings.find((d) => d.id === id);
		return drawing ? enqueue(id, pointIntent(visible(drawing).points, points)) : Promise.resolve();
	}
	function enqueue(id: string, intent: DrawingIntent[], pair = state.pair): Promise<void> {
		const drawing = list(pair).find((d) => d.id === id);
		if (!drawing || !intent.length) return Promise.resolve();
		let saving = updates.get(id);
		if (!saving || saving.pair !== pair) {
			saving = { pair, confirmed: drawing, operations: [] };
			updates.set(id, saving);
		}
		changed(id);
		const current = saving;
		const completion = new Promise<void>((finish) => current.operations.push({ intent, finish }));
		publish();
		if (!current.creating && current.operations.length === 1) void saveNext(id, current);
		return completion;
	}
	async function saveNext(id: string, saving: Updates) {
		const operation = saving.operations[0];
		const intended = applyIntent(saving.confirmed, operation.intent);
		// The endpoint accepts whole style/points values. Materialize only the requested
		// fields on confirmed state, so a failed earlier value cannot hitchhike on a save.
		const patch: UpdateDrawingInput = {};
		if (operation.intent.some((c) => c.kind !== 'points')) patch.style = intended.style;
		if (operation.intent.some((c) => c.kind === 'points')) patch.points = intended.points;
		try {
			saving.confirmed = (await options.persistence.update(id, patch)) ?? intended;
		} catch {
			reportError('updateError', 'Unable to save Drawing changes.');
		}
		saving.operations.shift();
		changed(id);
		setList(
			saving.pair,
			list(saving.pair).map((d) => (d.id === id ? saving.confirmed : d))
		);
		publish();
		operation.finish();
		if (saving.deletion) void deleteSaved(id, saving);
		else if (saving.operations.length) void saveNext(id, saving);
		else if (updates.get(id) === saving) updates.delete(id);
	}
	function activate(pair: string) {
		if (state.pair !== pair) {
			state.selectedDrawingId = null;
			state.settingsDrawingId = null;
			state.identityReplacement = null;
		}
		state.pair = pair;
		state.drawings = list(pair);
		publish();
	}
	// Controlled-list chart hosts retain their existing contract.
	function replace(pair: string, drawings: Drawing[]) {
		setList(pair, drawings);
		activate(pair);
	}
	async function loadPair(pair: string) {
		activate(pair);
		const started = revision;
		const protectedIds = new Set(
			[...updates].filter(([, saving]) => saving.pair === pair).map(([id]) => id)
		);
		if (pending?.pair === pair) protectedIds.add(pending.id);
		const token = {};
		loads.set(pair, token);
		deferredLoads.delete(pair);
		try {
			const loaded = await options.persistence.load?.(pair);
			if (!loaded || loads.get(pair) !== token) return;
			function reconcile() {
				if (loads.get(pair) !== token) return;
				for (const [id, version] of revisions) if (version > started) protectedIds.add(id);
				const saving = [...updates].filter(([, operation]) => operation.pair === pair);
				for (const [id] of saving) protectedIds.add(id);
				if (pending?.pair === pair) protectedIds.add(pending.id);
				const creating = saving.some(([, operation]) => operation.creating);
				const current = list(pair);
				const known = new Set(current.map((drawing) => drawing.id));
				// A load can see a creation's saved row before its response supplies the
				// identity. Defer unfamiliar rows until those identities are known.
				setList(pair, [
					...loaded!.filter(
						(drawing) => !protectedIds.has(drawing.id) && (!creating || known.has(drawing.id))
					),
					...current.filter((drawing) => protectedIds.has(drawing.id))
				]);
				if (creating) deferredLoads.set(pair, reconcile);
				else deferredLoads.delete(pair);
				publish();
			}
			reconcile();
		} catch {
			// A failed refresh retains this page's known Drawings and pending intent.
		}
	}
	function remove(id: string): Promise<void> {
		if (pending?.id === id) {
			cancelTimer?.();
			cancelTimer = null;
			pending = null;
		}
		const index = state.drawings.findIndex((d) => d.id === id);
		if (index < 0) return Promise.resolve();
		const saving = updates.get(id) ?? {
			pair: state.pair,
			confirmed: state.drawings[index],
			operations: []
		};
		updates.set(id, saving);
		// The first operation is active unless creation still owns the transport.
		const active = !saving.creating && saving.operations.length > 0;
		const discarded = saving.operations.splice(active ? 1 : 0);
		for (const operation of discarded) operation.finish();
		const completion = new Promise<void>((finish) => {
			saving.deletion = { index, finish };
		});
		changed(id);
		setList(
			saving.pair,
			list(saving.pair).filter((d) => d.id !== id)
		);
		if (state.selectedDrawingId === id) state.selectedDrawingId = null;
		if (state.settingsDrawingId === id) state.settingsDrawingId = null;
		publish();
		if (!saving.creating && !active) void deleteSaved(id, saving);
		return completion;
	}
	async function deleteSaved(id: string, saving: Updates) {
		const deletion = saving.deletion!;
		try {
			await options.persistence.delete(id);
		} catch {
			const restored = list(saving.pair).filter((d) => d.id !== id);
			restored.splice(Math.min(deletion.index, restored.length), 0, saving.confirmed);
			setList(saving.pair, restored);
			reportError('deletionError', 'Unable to delete Drawing.');
		}
		changed(id);
		updates.delete(id);
		publish();
		deletion.finish();
	}

	async function create(draft: DrawingDraft) {
		const pair = state.pair;
		const id = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const now = Date.now();
		const drawing = { ...draft, id, pair, createdAt: now, updatedAt: now };
		const saving: Updates = { pair, confirmed: drawing, operations: [], creating: true };
		updates.set(id, saving);
		changed(id);
		setList(pair, [...list(pair), drawing]);
		publish();
		try {
			const saved = await options.persistence.create({ ...draft, pair });
			// Callback-only hosts supply their own list. Without a saved identity,
			// keep intent local rather than passing a temporary ID to update transport.
			if (!saved) return;
			saving.confirmed = saved;
			saving.creating = false;
			updates.delete(id);
			updates.set(saved.id, saving);
			if (pending?.id === id) pending.id = saved.id;
			changed(id);
			changed(saved.id);
			setList(
				pair,
				list(pair).map((d) => (d.id === id ? saved : d))
			);
			if (state.pair === pair) {
				if (state.selectedDrawingId === id) state.selectedDrawingId = saved.id;
				if (state.settingsDrawingId === id) state.settingsDrawingId = saved.id;
				state.identityReplacement = { temporaryId: id, savedId: saved.id };
			}
			publish();
			if (saving.deletion) void deleteSaved(saved.id, saving);
			else if (saving.operations.length) void saveNext(saved.id, saving);
			else updates.delete(saved.id);
			deferredLoads.get(pair)?.();
		} catch {
			updates.delete(id);
			for (const operation of saving.operations) operation.finish();
			saving.deletion?.finish();
			if (pending?.id === id) {
				cancelTimer?.();
				cancelTimer = null;
				pending = null;
			}
			changed(id);
			setList(
				pair,
				list(pair).filter((d) => d.id !== id)
			);
			if (state.pair === pair) {
				if (state.selectedDrawingId === id) state.selectedDrawingId = null;
				if (state.settingsDrawingId === id) state.settingsDrawingId = null;
			}
			deferredLoads.get(pair)?.();
			reportError('creationError', 'Unable to create Drawing.');
			publish();
		}
	}
	return {
		subscribe: store.subscribe,
		select,
		create,
		replace,
		loadPair,
		openSettings,
		closeSettings,
		previewStyle,
		commitStyle,
		applyTemplate,
		commitPoints,
		delete: remove,
		flush
	};
}

export type DrawingEditing = ReturnType<typeof createDrawingEditing>;
