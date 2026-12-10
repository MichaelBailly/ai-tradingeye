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
	UpdateDrawingInput
} from '#lib/types/drawings.ts';
import type { StorageLike } from '#lib/chart/preferences.ts';

/** A void result supports controlled-list hosts using the chart callback adapter. */
export interface DrawingPersistence {
	load?(pair: string, signal?: AbortSignal): Promise<Drawing[]>;
	create(input: CreateDrawingInput): Promise<Drawing | void>;
	update(id: string, patch: UpdateDrawingInput): Promise<Drawing | void>;
	delete(id: string): Promise<void>;
}

type Change = { path: string[]; value: unknown };

// Capture only fields the user changed. Arrays of unchanged length (anchors and
// Fibonacci levels) retain independent fields; adding/removing levels replaces the list.
function changes(
	previous: unknown,
	next: unknown,
	path: string[] = [],
	confirmed: unknown = previous
): Change[] {
	if (JSON.stringify(previous) === JSON.stringify(next)) return [];
	// A later edit to a structurally changed level list reasserts that list. Its
	// indices cannot safely address the confirmed list if the structural save fails.
	if (
		path.at(-1) === 'levels' &&
		Array.isArray(previous) &&
		Array.isArray(confirmed) &&
		JSON.stringify(previous.map((level: { ratio: unknown }) => level.ratio)) !==
			JSON.stringify(confirmed.map((level: { ratio: unknown }) => level.ratio))
	) {
		return [{ path, value: next }];
	}
	if (
		previous &&
		next &&
		typeof previous === 'object' &&
		typeof next === 'object' &&
		(!Array.isArray(next) || (Array.isArray(previous) && previous.length === next.length))
	) {
		return Object.entries(next).flatMap(([key, value]) =>
			changes(
				Reflect.get(previous, key),
				value,
				[...path, key],
				confirmed && typeof confirmed === 'object' ? Reflect.get(confirmed, key) : undefined
			)
		);
	}
	return [{ path, value: next }];
}
function applyIntent(drawing: Drawing, intent: Change[]): Drawing {
	const result = JSON.parse(JSON.stringify(drawing)) as Drawing;
	for (const { path, value } of intent) {
		let target: object = result;
		for (const key of path.slice(0, -1)) target = Reflect.get(target, key) as object;
		Reflect.set(target, path.at(-1)!, JSON.parse(JSON.stringify(value)));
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

	type Operation = { intent: Change[]; finish: () => void };
	type Updates = {
		pair: string;
		confirmed: Drawing;
		operations: Operation[];
		creating?: boolean;
		deletion?: { index: number; finish: () => void };
	};
	const updates = new Map<string, Updates>();
	let pending: { pair: string; id: string; intent: Change[] } | null = null;
	let cancelDeletionError: (() => void) | null = null;
	let cancelCreationError: (() => void) | null = null;
	let cancelError: (() => void) | null = null;
	let cancelTimer: (() => void) | null = null;
	const scheduler = options.scheduler ?? {
		schedule(callback: () => void, delay: number) {
			const timer = setTimeout(callback, delay);
			return () => clearTimeout(timer);
		}
	};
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
		const intent = changes(
			visible(drawing).style,
			style,
			['style'],
			updates.get(id)?.confirmed.style ?? drawing.style
		);
		pending = { pair: state.pair, id, intent: [...(pending?.intent ?? []), ...intent] };
		cancelTimer?.();
		cancelTimer = scheduler.schedule(flush, 150);
		publish();
	}
	function commitStyle(id: string, style: Drawing['style']) {
		rememberStyle(id, style);
		if (pending && pending.id !== id) flush();
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return Promise.resolve();
		const intent = [
			...(pending?.intent ?? []),
			...changes(
				visible(drawing).style,
				style,
				['style'],
				updates.get(id)?.confirmed.style ?? drawing.style
			)
		];
		cancelTimer?.();
		cancelTimer = null;
		pending = null;
		return enqueue(id, intent);
	}
	function commitPoints(id: string, points: Drawing['points']) {
		flush();
		const drawing = state.drawings.find((d) => d.id === id);
		return drawing
			? enqueue(id, changes(visible(drawing).points, points, ['points']))
			: Promise.resolve();
	}
	function enqueue(id: string, intent: Change[], pair = state.pair): Promise<void> {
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
		if (operation.intent.some((c) => c.path[0] === 'style')) patch.style = intended.style;
		if (operation.intent.some((c) => c.path[0] === 'points')) patch.points = intended.points;
		try {
			saving.confirmed = (await options.persistence.update(id, patch)) ?? intended;
		} catch {
			state.updateError = 'Unable to save Drawing changes.';
			cancelError?.();
			cancelError = scheduler.schedule(() => {
				state.updateError = null;
				cancelError = null;
				publish();
			}, 4000);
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
			state.deletionError = 'Unable to delete Drawing.';
			cancelDeletionError?.();
			cancelDeletionError = scheduler.schedule(() => {
				state.deletionError = null;
				cancelDeletionError = null;
				publish();
			}, 4000);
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
			state.creationError = 'Unable to create Drawing.';
			cancelCreationError?.();
			cancelCreationError = scheduler.schedule(() => {
				state.creationError = null;
				cancelCreationError = null;
				publish();
			}, 4000);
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
		commitPoints,
		delete: remove,
		flush
	};
}

export type DrawingEditing = ReturnType<typeof createDrawingEditing>;
