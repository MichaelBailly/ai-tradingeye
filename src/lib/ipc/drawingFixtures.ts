import type { DrawingDefaults } from './types.ts';
import {
	applyDrawingUpdate,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type CreateDrawingInput,
	type Drawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';

export interface CreateDrawingFixtureMeta {
	id: string;
	now: number;
	defaults?: DrawingDefaults;
}

/**
 * Construct a complete, discriminated Drawing response fixture from a CreateDrawingInput
 * without type assertions so contract drift (missing fields or mismatched styles) fails typechecking.
 */
export function buildDrawingFromCreateInput(
	input: CreateDrawingInput,
	meta: CreateDrawingFixtureMeta
): Drawing {
	const locked = input.locked ?? false;
	switch (input.type) {
		case 'rectangle':
			return {
				locked,
				id: meta.id,
				instrument: input.instrument,
				type: 'rectangle',
				points: input.points,
				style: {
					...(meta.defaults?.rectangle ?? DEFAULT_RECTANGLE_STYLE),
					...input.style
				},
				createdAt: meta.now,
				updatedAt: meta.now
			};
		case 'ray':
			return {
				locked,
				id: meta.id,
				instrument: input.instrument,
				type: 'ray',
				points: input.points,
				style: {
					...(meta.defaults?.ray ?? DEFAULT_RAY_STYLE),
					...input.style
				},
				createdAt: meta.now,
				updatedAt: meta.now
			};
		case 'fibonacci_retracement':
			return {
				locked,
				id: meta.id,
				instrument: input.instrument,
				type: 'fibonacci_retracement',
				points: input.points,
				style: {
					...(meta.defaults?.fibonacciRetracement ?? DEFAULT_FIBONACCI_RETRACEMENT_STYLE),
					...input.style
				},
				createdAt: meta.now,
				updatedAt: meta.now
			};
	}
}

/**
 * Apply an UpdateDrawingInput to an existing Drawing response fixture while retaining
 * the discriminated union relationship between `type`, `points`, and `style`.
 */
export function buildUpdatedDrawing(
	existing: Drawing,
	patch: UpdateDrawingInput,
	now: number
): Drawing {
	const next = applyDrawingUpdate(existing, patch);
	return {
		...next,
		updatedAt: now
	};
}
