import { writable } from 'svelte/store';
import { applyDrawingUpdate } from '#lib/types/drawings.ts';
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
	create(input: CreateDrawingInput): Promise<Drawing | void>;
	update(id: string, patch: UpdateDrawingInput): Promise<Drawing | void>;
	delete(id: string): Promise<void>;
}

/** Open-page editing lifecycle. Save serialization and Pair-scoped pending intent are
 * deliberately left to subsequent #29 tickets; this extraction preserves existing saves. */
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
		defaultRectangleStyle: loadDefaultRectangleStyle(options.storage),
		defaultFibonacciStyle: loadDefaultFibonacciStyle(options.storage)
	};
	const store = writable(state);
	let pending: { id: string; style: Drawing['style'] } | null = null;
	let cancelTimer: (() => void) | null = null;
	const scheduler = options.scheduler ?? {
		schedule(callback: () => void, delay: number) {
			const timer = setTimeout(callback, delay);
			return () => clearTimeout(timer);
		}
	};
	const publish = () =>
		store.set({
			...state,
			drawings: state.drawings.map((d) =>
				pending?.id === d.id ? applyDrawingUpdate(d, { style: pending.style }) : d
			)
		});
	function flush() {
		cancelTimer?.();
		cancelTimer = null;
		if (!pending) return;
		const edit = pending;
		pending = null;
		void update(edit.id, { style: edit.style });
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
		pending = { id, style: { ...style } };
		cancelTimer?.();
		cancelTimer = scheduler.schedule(flush, 150);
		publish();
	}
	function commitStyle(id: string, style: Drawing['style']) {
		rememberStyle(id, style);
		cancelTimer?.();
		cancelTimer = null;
		pending = null;
		return update(id, { style: { ...style } });
	}
	async function update(id: string, patch: UpdateDrawingInput) {
		const pair = state.pair;
		const previous = state.drawings.find((d) => d.id === id);
		if (!previous) return;
		state.drawings = state.drawings.map((d) =>
			d.id === id ? { ...applyDrawingUpdate(d, patch), updatedAt: Date.now() } : d
		);
		publish();
		try {
			const saved = await options.persistence.update(id, patch);
			if (state.pair === pair && saved) {
				state.drawings = state.drawings.map((d) => (d.id === id ? saved : d));
				publish();
			}
		} catch {
			if (state.pair === pair) {
				state.drawings = state.drawings.map((d) => (d.id === id ? previous : d));
				publish();
			}
		}
	}
	function replace(pair: string, drawings: Drawing[]) {
		if (state.pair !== pair) {
			state.selectedDrawingId = null;
			state.settingsDrawingId = null;
		}
		state.pair = pair;
		state.drawings = drawings;
		publish();
	}
	async function remove(id: string) {
		// Toolbar deletion has always superseded its unsent style preview.
		if (pending?.id === id) {
			cancelTimer?.();
			cancelTimer = null;
			pending = null;
		}
		const pair = state.pair;
		const index = state.drawings.findIndex((d) => d.id === id);
		if (index < 0) return;
		const previous = state.drawings[index];
		state.drawings = state.drawings.filter((d) => d.id !== id);
		if (state.selectedDrawingId === id) state.selectedDrawingId = null;
		if (state.settingsDrawingId === id) state.settingsDrawingId = null;
		publish();
		try {
			await options.persistence.delete(id);
		} catch {
			if (state.pair === pair) {
				const restored = state.drawings.slice();
				restored.splice(Math.min(index, restored.length), 0, previous);
				state.drawings = restored;
				publish();
			}
		}
	}
	async function create(draft: DrawingDraft) {
		const pair = state.pair;
		const id = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const now = Date.now();
		state.drawings = [...state.drawings, { ...draft, id, pair, createdAt: now, updatedAt: now }];
		publish();
		try {
			const saved = await options.persistence.create({ ...draft, pair });
			if (state.pair === pair && saved) {
				state.drawings = state.drawings.map((d) => (d.id === id ? saved : d));
				if (state.selectedDrawingId === id) state.selectedDrawingId = saved.id;
				publish();
			}
		} catch {
			if (state.pair === pair) {
				state.drawings = state.drawings.filter((d) => d.id !== id);
				if (state.selectedDrawingId === id) state.selectedDrawingId = null;
				publish();
			}
		}
	}
	return {
		subscribe: store.subscribe,
		select,
		create,
		replace,
		openSettings,
		closeSettings,
		previewStyle,
		commitStyle,
		commitPoints: (id: string, points: Drawing['points']) => update(id, { points }),
		delete: remove,
		flush
	};
}

export type DrawingEditing = ReturnType<typeof createDrawingEditing>;
