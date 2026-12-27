import {
	applyDrawingUpdate,
	type CreateDrawingInput,
	type Drawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';

export interface CreateDrawingFixtureMeta {
	id: string;
	now: number;
}

/**
 * Construct a complete, discriminated Drawing response fixture from a CreateDrawingInput
 * without type assertions so contract drift (missing fields or mismatched styles) fails typechecking.
 */
export function buildDrawingFromCreateInput(
	input: CreateDrawingInput,
	meta: CreateDrawingFixtureMeta
): Drawing {
	const base = {
		locked: input.locked ?? false,
		id: meta.id,
		instrument: input.instrument,
		createdAt: meta.now,
		updatedAt: meta.now
	};
	switch (input.type) {
		case 'rectangle':
			return {
				...base,
				type: 'rectangle',
				points: [{ ...input.points[0] }, { ...input.points[1] }],
				style: { ...input.style }
			};
		case 'ray':
			return {
				...base,
				type: 'ray',
				points: [{ ...input.points[0] }, { ...input.points[1] }],
				style: { ...input.style }
			};
		case 'horizontal_line':
			return {
				...base,
				type: 'horizontal_line',
				points: [{ ...input.points[0] }],
				style: { ...input.style }
			};
		case 'fibonacci_retracement':
			return {
				...base,
				type: 'fibonacci_retracement',
				points: [{ ...input.points[0] }, { ...input.points[1] }],
				style: structuredClone(input.style)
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
