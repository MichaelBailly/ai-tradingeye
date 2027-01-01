import { writable } from 'svelte/store';
import { canonicalizeChartSelection } from '#lib/expressions/index.ts';
import {
	loadDefaultRectangleStyle,
	loadDefaultRayStyle,
	loadDefaultHorizontalLineStyle,
	loadDefaultFibonacciStyle,
	saveDefaultDrawingStyle
} from '#lib/chart/preferences.ts';
import type {
	CreateDrawingInput,
	Drawing,
	DrawingDraft,
	DrawingTool,
	DrawingPoint,
	FibonacciLevel,
	FibonacciRetracementStyle,
	HorizontalLineStyle,
	RectangleStyle,
	RayStyle,
	UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { applyDrawingUpdate, validateCreateDrawingInput } from '#lib/types/drawings.ts';
import type { DrawingDefaults } from '#lib/ipc/types.ts';
import type { StorageLike } from '#lib/chart/preferences.ts';
import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';

/** A void result supports controlled-list hosts using the chart callback adapter. */
export interface DrawingPersistence {
	load?(instrument: string, signal?: AbortSignal): Promise<Drawing[]>;
	create(input: CreateDrawingInput): Promise<Drawing | void>;
	update(id: string, patch: UpdateDrawingInput): Promise<Drawing | void>;
	delete(id: string): Promise<void>;
}

export interface DrawingClipboardSnapshot {
	instrument: string;
	drawing: DrawingDraft;
}

function drawingDraft(value: Drawing | CreateDrawingInput): DrawingDraft {
	switch (value.type) {
		case 'rectangle':
			return {
				type: 'rectangle',
				points: structuredClone(value.points),
				style: structuredClone(value.style)
			};
		case 'ray':
			return {
				type: 'ray',
				points: structuredClone(value.points),
				style: structuredClone(value.style)
			};
		case 'horizontal_line':
			return {
				type: 'horizontal_line',
				points: structuredClone(value.points),
				style: structuredClone(value.style)
			};
		case 'fibonacci_retracement':
			return {
				type: 'fibonacci_retracement',
				points: structuredClone(value.points),
				style: structuredClone(value.style)
			};
	}
}

type DrawingIntent =
	| { kind: 'locked'; locked: boolean }
	| { kind: 'points'; index: 0 | 1; fields: Partial<DrawingPoint> }
	| { kind: 'horizontalLineStyle'; fields: Partial<HorizontalLineStyle> }
	| { kind: 'rayStyle'; fields: Partial<RayStyle> }
	| { kind: 'rectangleStyle'; fields: Partial<RectangleStyle> }
	| {
			kind: 'fibonacciStyle';
			fields: Partial<Omit<FibonacciRetracementStyle, 'levels'>>;
	  }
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
	const indices: (0 | 1)[] = previous.length === 1 || next.length === 1 ? [0] : [0, 1];
	return indices.flatMap((index) => {
		const prevPoint = previous[index];
		const nextPoint = next[index];
		if (!prevPoint || !nextPoint) return [];
		const fields = changedFields(prevPoint, nextPoint, ['time', 'price']);
		return Object.keys(fields).length ? [{ kind: 'points', index, fields }] : [];
	});
}

function styleIntent(
	previous: Drawing['style'],
	next: Drawing['style'],
	confirmed: Drawing['style'],
	replaceAll = false
): DrawingIntent[] {
	if ('showPriceLabel' in previous && 'showPriceLabel' in next) {
		const fields = replaceAll
			? { ...next }
			: changedFields(previous, next, [
					'color',
					'opacity',
					'lineWidth',
					'lineStyle',
					'showPriceLabel'
				]);
		return Object.keys(fields).length ? [{ kind: 'horizontalLineStyle', fields }] : [];
	}
	if (
		'lineStyle' in previous &&
		'lineStyle' in next &&
		!('showPriceLabel' in previous) &&
		!('showPriceLabel' in next)
	) {
		const fields = replaceAll
			? { ...next }
			: changedFields(previous, next, ['color', 'opacity', 'lineWidth', 'lineStyle']);
		return Object.keys(fields).length ? [{ kind: 'rayStyle', fields }] : [];
	}
	if (replaceAll) {
		if ('showPriceLabel' in next) return [{ kind: 'horizontalLineStyle', fields: { ...next } }];
		if ('lineStyle' in next) return [{ kind: 'rayStyle', fields: { ...next } }];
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
			intent.push({
				kind: 'levels',
				levels: next.levels.map((level) => ({ ...level }))
			});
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
	const result: Drawing =
		drawing.type === 'horizontal_line'
			? {
					...drawing,
					points: [{ ...drawing.points[0] }],
					style: { ...drawing.style }
				}
			: drawing.type === 'ray'
				? {
						...drawing,
						points: [{ ...drawing.points[0] }, { ...drawing.points[1] }],
						style: { ...drawing.style }
					}
				: drawing.type === 'rectangle'
					? {
							...drawing,
							points: [{ ...drawing.points[0] }, { ...drawing.points[1] }],
							style: { ...drawing.style }
						}
					: {
							...drawing,
							points: [{ ...drawing.points[0] }, { ...drawing.points[1] }],
							style: {
								...drawing.style,
								levels: drawing.style.levels.map((level) => ({ ...level }))
							}
						};
	for (const change of intent) {
		switch (change.kind) {
			case 'locked':
				result.locked = change.locked;
				break;
			case 'points': {
				const target = result.points[change.index];
				if (target) Object.assign(target, change.fields);
				break;
			}
			case 'horizontalLineStyle':
				if (result.type === 'horizontal_line') Object.assign(result.style, change.fields);
				break;
			case 'rayStyle':
				if (result.type === 'ray') Object.assign(result.style, change.fields);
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
	instrument: string;
	drawings?: Drawing[];
	persistence: DrawingPersistence;
	storage?: StorageLike | null;
	initialDrawingDefaults?: DrawingDefaults;
	onDrawingDefaultsChange?: (defaults: DrawingDefaults) => void;
	scheduler?: { schedule(callback: () => void, delay: number): () => void };
}) {
	function normalizeSelectionKey(instrument: string) {
		return canonicalizeChartSelection(instrument) ?? instrument;
	}
	const state = {
		activeTool: 'pointer' as DrawingTool,
		draftDrawing: null as DrawingDraft | null,
		dragDrawing: null as Drawing | null,
		dragPoints: null as Drawing['points'] | null,
		lockAllDrawings: false,
		instrument: normalizeSelectionKey(options.instrument),
		drawings: options.drawings ?? [],
		selectedDrawingId: null as string | null,
		settingsDrawingId: null as string | null,
		loadError: null as string | null,
		updateError: null as string | null,
		creationError: null as string | null,
		deletionError: null as string | null,
		identityReplacement: null as {
			temporaryId: string;
			savedId: string;
		} | null,
		defaultRectangleStyle: options.initialDrawingDefaults
			? { ...options.initialDrawingDefaults.rectangle }
			: loadDefaultRectangleStyle(options.storage),
		defaultRayStyle: options.initialDrawingDefaults
			? { ...options.initialDrawingDefaults.ray }
			: loadDefaultRayStyle(options.storage),
		defaultHorizontalLineStyle: options.initialDrawingDefaults
			? { ...options.initialDrawingDefaults.horizontalLine }
			: loadDefaultHorizontalLineStyle(options.storage),
		defaultFibonacciStyle: options.initialDrawingDefaults
			? {
					...options.initialDrawingDefaults.fibonacciRetracement,
					levels: options.initialDrawingDefaults.fibonacciRetracement.levels.map((level) => ({
						...level
					}))
				}
			: loadDefaultFibonacciStyle(options.storage)
	};
	function freezeSnapshot<T>(value: T): T {
		if (value && typeof value === 'object') {
			for (const child of Object.values(value)) freezeSnapshot(child);
			Object.freeze(value);
		}
		return value;
	}
	const store = writable(freezeSnapshot(structuredClone(state)));
	const instruments = new Map<string, Drawing[]>([[state.instrument, state.drawings]]);
	const revisions = new Map<string, number>();
	const loads = new Map<string, object>();
	const deferredLoads = new Map<string, () => void>();
	let revision = 0;
	let session = 0;
	function list(instrument: string) {
		return instruments.get(instrument) ?? [];
	}
	function setList(instrument: string, drawings: Drawing[]) {
		instruments.set(instrument, drawings);
		if (state.instrument === instrument) state.drawings = drawings;
	}
	function changed(id: string) {
		revisions.set(id, ++revision);
	}

	type Operation = { intent: DrawingIntent[]; finish: () => void };
	type Updates = {
		session: number;
		instrument: string;
		confirmed: Drawing;
		operations: Operation[];
		creating?: boolean;
		deletion?: { index: number; finish: () => void };
	};
	const updates = new Map<string, Updates>();
	let pending: {
		instrument: string;
		id: string;
		intent: DrawingIntent[];
	} | null = null;
	type ErrorKey = 'updateError' | 'creationError' | 'deletionError';
	const errorDismissals: Partial<Record<ErrorKey, () => void>> = {};
	let cancelTimer: (() => void) | null = null;
	let drainError: string | null = null;
	let drainingCount = 0;
	let activeWrites = 0;
	let clipboard: DrawingClipboardSnapshot | null = null;
	let pasteOffsets = new Set<number>();
	const idleWaiters = new Set<() => void>();
	function notifyIfIdle() {
		if (activeWrites === 0 && idleWaiters.size > 0) {
			for (const resolve of idleWaiters) resolve();
			idleWaiters.clear();
		}
	}
	function beginWrite() {
		activeWrites += 1;
	}
	function endWrite() {
		activeWrites = Math.max(0, activeWrites - 1);
		notifyIfIdle();
	}
	function recordDrainFailure(message: string) {
		if (drainingCount > 0 && drainError === null) {
			drainError = message;
		}
	}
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
			saving?.instrument === state.instrument
				? saving.operations.reduce((d, op) => applyIntent(d, op.intent), saving.confirmed)
				: drawing;
		if (pending?.id === drawing.id) result = applyIntent(result, pending.intent);
		return result;
	}
	function publish() {
		if (state.dragDrawing && isLocked(state.dragDrawing.id)) {
			state.dragDrawing = null;
			state.dragPoints = null;
		}
		store.set(
			freezeSnapshot(
				structuredClone({
					...state,
					drawings: state.drawings.map((drawing) => {
						const result = visible(drawing);
						return state.dragDrawing?.id === drawing.id && state.dragPoints
							? applyDrawingUpdate(result, { points: state.dragPoints })
							: result;
					})
				})
			)
		);
	}
	function cancelPreview() {
		state.draftDrawing = null;
		state.dragDrawing = null;
		state.dragPoints = null;
		publish();
	}
	function setActiveTool(tool: DrawingTool) {
		if (state.activeTool === tool) return;
		state.draftDrawing = null;
		state.dragDrawing = null;
		state.dragPoints = null;
		state.activeTool = tool;
		if (tool !== 'pointer') {
			state.selectedDrawingId = null;
			state.settingsDrawingId = null;
			flush();
		}
		publish();
	}
	function beginDrag(id: string) {
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing || isLocked(id)) return false;
		state.dragDrawing = structuredClone(visible(drawing));
		state.dragPoints = null;
		publish();
		return true;
	}
	function previewPoints(id: string, points: Drawing['points']) {
		if (state.dragDrawing?.id !== id || isLocked(id)) return false;
		state.dragPoints = structuredClone(points);
		publish();
		return true;
	}
	function previewCreation(draft: DrawingDraft | null) {
		state.draftDrawing = draft;
		publish();
	}
	function flush() {
		cancelTimer?.();
		cancelTimer = null;
		if (!pending) return;
		const edit = pending;
		pending = null;
		void enqueue(edit.id, edit.intent, edit.instrument);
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
	function copySelected(): boolean {
		const selected = state.selectedDrawingId
			? state.drawings.find((drawing) => drawing.id === state.selectedDrawingId)
			: undefined;
		if (!selected) return false;
		clipboard = {
			instrument: state.instrument,
			drawing: drawingDraft(visible(selected))
		};
		pasteOffsets = new Set<number>();
		return true;
	}
	function canPaste(): boolean {
		return clipboard !== null && clipboard.instrument === state.instrument;
	}
	async function paste(
		translate: (snapshot: DrawingDraft, offset: number) => DrawingDraft | null
	): Promise<string | null> {
		const copied = clipboard;
		if (!copied || copied.instrument !== state.instrument) return null;
		const offsets = pasteOffsets;
		const offset = Math.max(0, ...offsets) + 20;
		let translated: DrawingDraft | null;
		try {
			translated = translate(structuredClone(copied.drawing), offset);
		} catch {
			translated = null;
		}
		if (translated === null) {
			reportError(
				'creationError',
				'Unable to paste Drawing because the translated anchors are invalid.'
			);
			return null;
		}
		const validated = validateCreateDrawingInput({
			...translated,
			instrument: copied.instrument
		});
		if (!validated.ok) {
			reportError(
				'creationError',
				'Unable to paste Drawing because the translated anchors are invalid.'
			);
			return null;
		}
		const instrument = state.instrument;
		const pasteSession = session;
		const previousSelection = state.selectedDrawingId;
		offsets.add(offset);
		const result = await create(drawingDraft(validated.value));
		if (state.instrument !== instrument || session !== pasteSession) return null;
		if (!result.ok) {
			offsets.delete(offset);
			if (state.selectedDrawingId === null) select(previousSelection);
			return null;
		}
		select(result.id);
		return result.id;
	}
	function rememberStyle(id: string, style: Drawing['style']) {
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return;
		saveDefaultDrawingStyle(drawing, style, options.storage);
		if ('borderColor' in style) state.defaultRectangleStyle = style;
		else if ('showPriceLabel' in style) state.defaultHorizontalLineStyle = style;
		else if ('lineStyle' in style) state.defaultRayStyle = style;
		else state.defaultFibonacciStyle = style;
		options.onDrawingDefaultsChange?.({
			rectangle: { ...state.defaultRectangleStyle },
			fibonacciRetracement: {
				...state.defaultFibonacciStyle,
				levels: state.defaultFibonacciStyle.levels.map((level) => ({
					...level
				}))
			},
			ray: { ...state.defaultRayStyle },
			horizontalLine: { ...state.defaultHorizontalLineStyle }
		});
	}
	function isLocked(id: string) {
		const drawing = state.drawings.find((d) => d.id === id);
		return state.lockAllDrawings || !!(drawing && visible(drawing).locked);
	}
	function setLockAllDrawings(locked: boolean) {
		if (state.lockAllDrawings === locked) return;
		state.lockAllDrawings = locked;
		publish();
	}
	function toggleLock(id: string) {
		if (state.lockAllDrawings) return Promise.resolve();
		flush();
		const drawing = state.drawings.find((d) => d.id === id);
		return drawing
			? enqueue(id, [{ kind: 'locked', locked: !visible(drawing).locked }])
			: Promise.resolve();
	}
	function previewStyle(id: string, style: Drawing['style'], deferSave = false) {
		if (isLocked(id)) return;
		if (!deferSave) rememberStyle(id, style);
		if (pending && pending.id !== id) flush();
		const drawing = state.drawings.find((d) => d.id === id);
		if (!drawing) return;
		const intent = styleIntent(
			visible(drawing).style,
			style,
			updates.get(id)?.confirmed.style ?? drawing.style
		);
		pending = {
			instrument: state.instrument,
			id,
			intent: [...(pending?.intent ?? []), ...intent]
		};
		cancelTimer?.();
		cancelTimer = deferSave ? null : scheduler.schedule(flush, 150);
		publish();
	}
	function commitStyle(id: string, style: Drawing['style'], replaceAll = false) {
		if (isLocked(id)) return Promise.resolve();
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
		if (isLocked(id)) return Promise.resolve();
		flush();
		const drawing = state.drawings.find((d) => d.id === id);
		if (state.dragDrawing?.id === id) {
			state.dragDrawing = null;
			state.dragPoints = null;
		}
		if (!drawing) {
			publish();
			return Promise.resolve();
		}
		const intent = pointIntent(visible(drawing).points, points);
		if (!intent.length) publish();
		return enqueue(id, intent);
	}
	function enqueue(
		id: string,
		intent: DrawingIntent[],
		instrument = state.instrument
	): Promise<void> {
		const drawing = list(instrument).find((d) => d.id === id);
		if (!drawing || !intent.length) return Promise.resolve();
		let saving = updates.get(id);
		if (!saving || saving.instrument !== instrument) {
			saving = { session, instrument, confirmed: drawing, operations: [] };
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
		if (operation.intent.some((c) => c.kind === 'locked')) patch.locked = intended.locked;
		if (operation.intent.some((c) => c.kind !== 'points' && c.kind !== 'locked'))
			patch.style = intended.style;
		if (operation.intent.some((c) => c.kind === 'points')) patch.points = intended.points;
		beginWrite();
		try {
			saving.confirmed = (await options.persistence.update(id, patch)) ?? intended;
		} catch {
			if (state.instrument === saving.instrument && session === saving.session)
				reportError('updateError', 'Unable to save Drawing changes.');
			recordDrainFailure('Unable to save Drawing changes.');
		}
		saving.operations.shift();
		changed(id);
		setList(
			saving.instrument,
			list(saving.instrument).map((d) => (d.id === id ? saving.confirmed : d))
		);
		publish();
		operation.finish();
		if (saving.deletion) void deleteSaved(id, saving);
		else if (saving.operations.length) void saveNext(id, saving);
		else if (updates.get(id) === saving) updates.delete(id);
		endWrite();
	}
	function activate(instrument: string) {
		if (state.instrument !== instrument) {
			session++;
			loads.delete(state.instrument);
			for (const key of Object.keys(errorDismissals) as ErrorKey[]) {
				errorDismissals[key]?.();
				delete errorDismissals[key];
				state[key] = null;
			}
			state.draftDrawing = null;
			state.dragDrawing = null;
			state.dragPoints = null;
			state.activeTool = 'pointer';
			clipboard = null;
			state.selectedDrawingId = null;
			state.settingsDrawingId = null;
			state.identityReplacement = null;
			state.loadError = null;
		}
		state.instrument = instrument;
		state.drawings = list(instrument);
		publish();
	}
	// Controlled-list chart hosts retain their existing contract.
	function replace(
		rawInstrument: string,
		drawings: Drawing[],
		identityReplacement?: { temporaryId: string; savedId: string } | null
	) {
		const instrument = normalizeSelectionKey(rawInstrument);
		if (identityReplacement) {
			const { temporaryId, savedId } = identityReplacement;
			if (state.selectedDrawingId === temporaryId) state.selectedDrawingId = savedId;
			if (state.dragDrawing?.id === temporaryId)
				state.dragDrawing = { ...state.dragDrawing, id: savedId };
		}
		if (state.selectedDrawingId && !drawings.some((d) => d.id === state.selectedDrawingId))
			state.selectedDrawingId = null;
		if (state.dragDrawing && !drawings.some((d) => d.id === state.dragDrawing?.id)) {
			state.dragDrawing = null;
			state.dragPoints = null;
		}
		setList(instrument, drawings);
		activate(instrument);
	}
	async function loadInstrument(rawInstrument: string) {
		const instrument = normalizeSelectionKey(rawInstrument);
		if (state.instrument === instrument) state.loadError = null;
		activate(instrument);
		const started = revision;
		const protectedIds = new Set(
			[...updates].filter(([, saving]) => saving.instrument === instrument).map(([id]) => id)
		);
		if (pending?.instrument === instrument) protectedIds.add(pending.id);
		const token = {};
		loads.set(instrument, token);
		deferredLoads.delete(instrument);
		try {
			const loaded = await options.persistence.load?.(instrument);
			if (!loaded || loads.get(instrument) !== token) return;
			if (state.instrument === instrument) state.loadError = null;
			function reconcile() {
				if (loads.get(instrument) !== token) return;
				for (const [id, version] of revisions) if (version > started) protectedIds.add(id);
				const saving = [...updates].filter(([, operation]) => operation.instrument === instrument);
				for (const [id] of saving) protectedIds.add(id);
				if (pending?.instrument === instrument) protectedIds.add(pending.id);
				const creating = saving.some(([, operation]) => operation.creating);
				const current = list(instrument);
				const known = new Set(current.map((drawing) => drawing.id));
				// A load can see a creation's saved row before its response supplies the
				// identity. Defer unfamiliar rows until those identities are known.
				setList(instrument, [
					...loaded!.filter(
						(drawing) => !protectedIds.has(drawing.id) && (!creating || known.has(drawing.id))
					),
					...current.filter((drawing) => protectedIds.has(drawing.id))
				]);
				if (creating) deferredLoads.set(instrument, reconcile);
				else deferredLoads.delete(instrument);
				publish();
			}
			reconcile();
		} catch (error) {
			// A failed refresh retains this page's known Drawings and pending intent while surfacing the error.
			if (loads.get(instrument) !== token || state.instrument !== instrument) return;
			state.loadError =
				error instanceof Error && error.message.trim().length > 0
					? error.message
					: 'Unable to load Drawings.';
			publish();
		}
	}
	function remove(id: string): Promise<void> {
		if (isLocked(id)) return Promise.resolve();
		if (state.dragDrawing?.id === id) {
			state.dragDrawing = null;
			state.dragPoints = null;
		}
		if (pending?.id === id) {
			cancelTimer?.();
			cancelTimer = null;
			pending = null;
		}
		const index = state.drawings.findIndex((d) => d.id === id);
		if (index < 0) return Promise.resolve();
		const saving = updates.get(id) ?? {
			session,
			instrument: state.instrument,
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
			saving.instrument,
			list(saving.instrument).filter((d) => d.id !== id)
		);
		if (state.selectedDrawingId === id) state.selectedDrawingId = null;
		if (state.settingsDrawingId === id) state.settingsDrawingId = null;
		publish();
		if (!saving.creating && !active) void deleteSaved(id, saving);
		return completion;
	}
	async function deleteSaved(id: string, saving: Updates) {
		const deletion = saving.deletion!;
		beginWrite();
		try {
			await options.persistence.delete(id);
		} catch {
			const restored = list(saving.instrument).filter((d) => d.id !== id);
			restored.splice(Math.min(deletion.index, restored.length), 0, saving.confirmed);
			setList(saving.instrument, restored);
			if (state.instrument === saving.instrument && session === saving.session)
				reportError('deletionError', 'Unable to delete Drawing.');
			recordDrainFailure('Unable to delete Drawing.');
		}
		changed(id);
		updates.delete(id);
		publish();
		deletion.finish();
		endWrite();
	}

	async function create(draft: DrawingDraft) {
		const instrument = state.instrument;
		const id = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const now = Date.now();
		const drawing = {
			...draft,
			locked: false,
			id,
			instrument,
			createdAt: now,
			updatedAt: now
		};
		const saving: Updates = {
			session,
			instrument,
			confirmed: drawing,
			operations: [],
			creating: true
		};
		updates.set(id, saving);
		changed(id);
		setList(instrument, [...list(instrument), drawing]);
		state.selectedDrawingId = id;
		publish();
		beginWrite();
		try {
			const saved = await options.persistence.create({
				...draft,
				instrument,
				locked: false
			});
			// Callback-only hosts supply their own list. Without a saved identity,
			// keep intent local rather than passing a temporary ID to update transport.
			if (!saved) return { ok: true as const, id };
			saving.confirmed = saved;
			saving.creating = false;
			updates.delete(id);
			updates.set(saved.id, saving);
			if (pending?.id === id) pending.id = saved.id;
			if (state.dragDrawing?.id === id) state.dragDrawing = { ...state.dragDrawing, id: saved.id };
			changed(id);
			changed(saved.id);
			setList(
				instrument,
				list(instrument).map((d) => (d.id === id ? saved : d))
			);
			if (state.instrument === instrument) {
				if (state.selectedDrawingId === id) state.selectedDrawingId = saved.id;
				if (state.settingsDrawingId === id) state.settingsDrawingId = saved.id;
				state.identityReplacement = { temporaryId: id, savedId: saved.id };
			}
			publish();
			if (saving.deletion) void deleteSaved(saved.id, saving);
			else if (saving.operations.length) void saveNext(saved.id, saving);
			else updates.delete(saved.id);
			deferredLoads.get(instrument)?.();
			return { ok: true as const, id: saved.id };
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
				instrument,
				list(instrument).filter((d) => d.id !== id)
			);
			if (state.instrument === instrument) {
				if (state.selectedDrawingId === id) state.selectedDrawingId = null;
				if (state.settingsDrawingId === id) state.settingsDrawingId = null;
				if (state.dragDrawing?.id === id) {
					state.dragDrawing = null;
					state.dragPoints = null;
				}
			}
			deferredLoads.get(instrument)?.();
			if (state.instrument === instrument && session === saving.session)
				reportError('creationError', 'Unable to create Drawing.');
			recordDrainFailure('Unable to create Drawing.');
			publish();
			return { ok: false as const };
		} finally {
			endWrite();
		}
	}

	async function drainPendingWrites(): Promise<{
		ok: boolean;
		error: string | null;
	}> {
		drainingCount += 1;
		try {
			flush();
			while (activeWrites > 0) {
				await new Promise<void>((resolve) => {
					idleWaiters.add(resolve);
				});
			}
			if (drainError !== null) {
				return { ok: false, error: drainError };
			}
			return { ok: true, error: null };
		} finally {
			drainingCount = Math.max(0, drainingCount - 1);
		}
	}

	function clearDrainError(): void {
		drainError = null;
	}

	function dispose(): void {
		cancelTimer?.();
		cancelTimer = null;
		pending = null;
		for (const key of Object.keys(errorDismissals) as ErrorKey[]) {
			errorDismissals[key]?.();
			delete errorDismissals[key];
		}
		loads.clear();
		deferredLoads.clear();
	}

	return {
		subscribe: store.subscribe,
		cancelPreview,
		setActiveTool,
		beginDrag,
		previewPoints,
		previewCreation,
		toggleLock,
		setLockAllDrawings,
		isLocked,
		select,
		create,
		replace,
		loadInstrument,
		openSettings,
		closeSettings,
		previewStyle,
		commitStyle,
		applyTemplate,
		commitPoints,
		copySelected,
		canPaste,
		paste,
		delete: remove,
		flush,
		drainPendingWrites,
		clearDrainError,
		dispose
	};
}

export type DrawingEditing = ReturnType<typeof createDrawingEditing>;
