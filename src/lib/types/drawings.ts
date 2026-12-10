import { normalizePairParam } from './market';

export const DRAWING_TYPES = ['rectangle'] as const;

export type DrawingType = (typeof DRAWING_TYPES)[number];

export type DrawingTool = 'pointer' | DrawingType;

export interface DrawingPoint {
	/** UTC Unix timestamp in seconds */
	time: number;
	/** Exact positive price level */
	price: number;
}

export type RectanglePoints = [DrawingPoint, DrawingPoint];

export interface RectangleStyle {
	borderColor: string;
	borderOpacity: number;
	borderWidth: number;
	fillColor: string;
	fillOpacity: number;
}

export const DEFAULT_RECTANGLE_STYLE: RectangleStyle = {
	borderColor: '#2962ff',
	borderOpacity: 1,
	borderWidth: 1,
	fillColor: '#2962ff',
	fillOpacity: 0.2
};

export interface RectangleDrawing {
	id: string;
	pair: string;
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
	createdAt: number;
	updatedAt: number;
}

export type Drawing = RectangleDrawing;

export interface RectangleDraft {
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
}

export type DrawingDraft = {
	[T in DrawingType]: Pick<Extract<Drawing, { type: T }>, 'type' | 'points' | 'style'>;
}[DrawingType];

export interface CreateRectangleInput {
	pair: string;
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
}

export type CreateDrawingInput = {
	[T in DrawingType]: Extract<DrawingDraft, { type: T }> & { pair: string };
}[DrawingType];

export interface UpdateRectangleInput {
	points?: RectanglePoints;
	style?: RectangleStyle;
}

export type UpdateDrawingInput = {
	[T in DrawingType]: Partial<Pick<Extract<Drawing, { type: T }>, 'points' | 'style'>>;
}[DrawingType];

export interface DrawingsResponse {
	pair: string;
	drawings: Drawing[];
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidHexColor(value: unknown): value is string {
	return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function validateDrawingPoint(raw: unknown): ValidationResult<DrawingPoint> {
	if (!isRecord(raw)) {
		return { ok: false, error: 'Each drawing point must be an object with time and price.' };
	}
	const { time, price } = raw;
	if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
		return { ok: false, error: 'Point time must be a non-negative finite Unix timestamp.' };
	}
	if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
		return { ok: false, error: 'Point price must be a positive finite number.' };
	}
	return { ok: true, value: { time: Math.round(time), price } };
}

export function validateRectanglePoints(raw: unknown): ValidationResult<RectanglePoints> {
	if (!Array.isArray(raw) || raw.length !== 2) {
		return { ok: false, error: 'Rectangle points must be a 2-element array.' };
	}
	const p1 = validateDrawingPoint(raw[0]);
	if (!p1.ok) return p1;
	const p2 = validateDrawingPoint(raw[1]);
	if (!p2.ok) return p2;
	return { ok: true, value: [p1.value, p2.value] };
}

export function validateRectangleStyle(
	raw: unknown,
	fallback: RectangleStyle = DEFAULT_RECTANGLE_STYLE
): ValidationResult<RectangleStyle> {
	if (raw === undefined) {
		return { ok: true, value: { ...fallback } };
	}
	if (!isRecord(raw)) {
		return { ok: false, error: 'Rectangle style must be an object.' };
	}

	const borderColor = raw.borderColor ?? fallback.borderColor;
	if (!isValidHexColor(borderColor)) {
		return { ok: false, error: 'borderColor must be a 6-digit hex color (e.g. #2962ff).' };
	}

	const borderOpacity = raw.borderOpacity ?? fallback.borderOpacity;
	if (!isFiniteInRange(borderOpacity, 0, 1)) {
		return { ok: false, error: 'borderOpacity must be between 0 and 1.' };
	}

	const borderWidth = raw.borderWidth ?? fallback.borderWidth;
	if (!isFiniteInRange(borderWidth, 1, 4)) {
		return { ok: false, error: 'borderWidth must be between 1 and 4.' };
	}

	const fillColor = raw.fillColor ?? fallback.fillColor;
	if (!isValidHexColor(fillColor)) {
		return { ok: false, error: 'fillColor must be a 6-digit hex color (e.g. #2962ff).' };
	}

	const fillOpacity = raw.fillOpacity ?? fallback.fillOpacity;
	if (!isFiniteInRange(fillOpacity, 0, 1)) {
		return { ok: false, error: 'fillOpacity must be between 0 and 1.' };
	}

	return {
		ok: true,
		value: {
			borderColor: borderColor.toLowerCase(),
			borderOpacity,
			borderWidth,
			fillColor: fillColor.toLowerCase(),
			fillOpacity
		}
	};
}

export function validateCreateDrawingInput(raw: unknown): ValidationResult<CreateDrawingInput> {
	if (!isRecord(raw)) {
		return { ok: false, error: 'Drawing payload must be a JSON object.' };
	}

	if (typeof raw.pair !== 'string' || raw.pair.trim().length === 0) {
		return { ok: false, error: 'pair must be a non-empty string.' };
	}
	const pair = normalizePairParam(raw.pair);

	switch (raw.type) {
		case 'rectangle': {
			const points = validateRectanglePoints(raw.points);
			if (!points.ok) return points;
			const style = validateRectangleStyle(raw.style);
			if (!style.ok) return style;
			return {
				ok: true,
				value: {
					pair,
					type: 'rectangle',
					points: points.value,
					style: style.value
				}
			};
		}
		default:
			return {
				ok: false,
				error: `Unsupported drawing type "${String(raw.type)}". Supported: ${DRAWING_TYPES.join(', ')}.`
			};
	}
}

export function validateUpdateDrawingInput(
	raw: unknown,
	existing: Drawing
): ValidationResult<UpdateDrawingInput> {
	if (!isRecord(raw)) {
		return { ok: false, error: 'Update payload must be a JSON object.' };
	}

	const hasPoints = raw.points !== undefined;
	const hasStyle = raw.style !== undefined;
	if (!hasPoints && !hasStyle) {
		return { ok: false, error: 'At least one of "points" or "style" must be provided.' };
	}

	switch (existing.type) {
		case 'rectangle':
			return validateUpdateRectangleInput(raw, existing);
	}
}

function validateUpdateRectangleInput(
	raw: Record<string, unknown>,
	existing: RectangleDrawing
): ValidationResult<UpdateRectangleInput> {
	const update: UpdateRectangleInput = {};

	if (raw.points !== undefined) {
		const points = validateRectanglePoints(raw.points);
		if (!points.ok) return points;
		update.points = points.value;
	}

	if (raw.style !== undefined) {
		const style = validateRectangleStyle(raw.style, existing.style);
		if (!style.ok) return style;
		update.style = style.value;
	}

	return { ok: true, value: update };
}

/** Apply a validated update while retaining the Drawing discriminator. */
export function applyDrawingUpdate(drawing: Drawing, update: UpdateDrawingInput): Drawing {
	switch (drawing.type) {
		case 'rectangle':
			return {
				...drawing,
				points: update.points ? [{ ...update.points[0] }, { ...update.points[1] }] : drawing.points,
				style: update.style ? { ...update.style } : drawing.style
			};
	}
}
