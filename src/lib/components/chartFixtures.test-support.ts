import { createDrawingEditing, type DrawingPersistence } from '#lib/drawings/editing.ts';
import type { Drawing } from '#lib/types/drawings.ts';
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
}) {
	const editing = createDrawingEditing({
		...options,
		persistence: {
			create: (input) =>
				Promise.resolve({
					...input,
					id: `created-${nextIdentity++}`,
					locked: false,
					createdAt: 1,
					updatedAt: 1
				}),
			update: (id, patch) =>
				Promise.resolve({
					...get(editing).drawings.find((d) => d.id === id)!,
					...patch
				} as Drawing),
			delete: () => Promise.resolve(),
			...options.persistence
		}
	});
	return editing;
}
