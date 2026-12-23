import { createDrawingEditing, type DrawingPersistence } from '#lib/drawings/editing.ts';
import type { Drawing, CreateDrawingInput, UpdateDrawingInput } from '#lib/types/drawings.ts';
import { get } from 'svelte/store';
import { createIndicatorSettings } from '#lib/indicators/settings.ts';
import {
	DEFAULT_APPLIED_INDICATOR_SETTINGS,
	DEFAULT_RSI_PATTERN_SETTINGS,
	type AppliedIndicatorSettings
} from '#lib/indicators/appliedSettings.ts';
import { DEFAULT_RSI_THRESHOLDS } from '#lib/chart/rsi.ts';
import { normalizeRsiAppearance } from '#lib/indicators/appearance.ts';
import type { IndicatorSettingsOptions } from '#lib/indicators/settings.ts';

export function testIndicatorSettings(
	initial: AppliedIndicatorSettings = DEFAULT_APPLIED_INDICATOR_SETTINGS,
	onChange?: IndicatorSettingsOptions['onChange']
) {
	return createIndicatorSettings(null, {
		initial: {
			bollinger: { ...initial.bollinger },
			rsi: {
				...DEFAULT_RSI_PATTERN_SETTINGS,
				...initial.rsi,
				thresholds: initial.rsi.thresholds ?? DEFAULT_RSI_THRESHOLDS,
				appearance: normalizeRsiAppearance(initial.rsi.appearance)
			}
		},
		onChange
	});
}

let nextIdentity = 0;

export function testDrawingEditing(options: {
	instrument: string;
	drawings?: Drawing[];
	persistence?: Partial<DrawingPersistence>;
	onCreate?: (input: CreateDrawingInput) => void;
	onUpdate?: (id: string, patch: UpdateDrawingInput) => void;
	onDelete?: (id: string) => void;
}) {
	const editing = createDrawingEditing({
		instrument: options.instrument,
		drawings: options.drawings,
		persistence: {
			create: (input) => {
				options.onCreate?.(input);
				return Promise.resolve({
					...input,
					id: `created-${nextIdentity++}`,
					locked: false,
					createdAt: 1,
					updatedAt: 1
				});
			},
			update: (id, patch) => {
				options.onUpdate?.(id, patch);
				const current = get(editing).drawings.find((drawing) => drawing.id === id);
				return Promise.resolve(current ? ({ ...current, ...patch } as Drawing) : undefined);
			},
			delete: (id) => {
				options.onDelete?.(id);
				return Promise.resolve();
			},
			...options.persistence
		}
	});
	return editing;
}
