import { parseResolvedExpression } from '#lib/expressions/index.ts';
import { parseInstrumentId } from './market';

export const DRAWING_TYPES = [
	'rectangle',
	'fibonacci_retracement',
	'ray',
	'horizontal_line'
] as const;

export type DrawingType = (typeof DRAWING_TYPES)[number];

export type DrawingTool = 'pointer' | DrawingType;

export interface DrawingPoint {
	/** UTC Unix timestamp in seconds */
	time: number;
	/** Exact positive price level */
	price: number;
}

export type DrawingPoints = [DrawingPoint, DrawingPoint];

export type HorizontalLinePoints = [DrawingPoint];

export type RectanglePoints = DrawingPoints;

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
	locked: boolean;
	id: string;
	instrument: string;
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
	createdAt: number;
	updatedAt: number;
}

export interface FibonacciLevel {
	ratio: number;
	enabled: boolean;
	color: string;
}

export interface FibonacciRetracementStyle {
	levels: FibonacciLevel[];
	useSingleColor: boolean;
	singleColor: string;
	lineWidth: number;
	backgroundOpacity: number;
	showTrendline: boolean;
	showLabels: boolean;
	showPrices: boolean;
	labelFormat: 'values' | 'percent';
	labelAlign: 'left' | 'right';
	extendLeft: boolean;
	extendRight: boolean;
	reverse: boolean;
}

export const DEFAULT_FIBONACCI_RETRACEMENT_STYLE: FibonacciRetracementStyle = {
	levels: [
		{ ratio: 0, enabled: true, color: '#787b86' },
		{ ratio: 0.236, enabled: true, color: '#f23645' },
		{ ratio: 0.382, enabled: true, color: '#ff9800' },
		{ ratio: 0.5, enabled: true, color: '#ffeb3b' },
		{ ratio: 0.618, enabled: true, color: '#4caf50' },
		{ ratio: 0.786, enabled: true, color: '#00bcd4' },
		{ ratio: 1, enabled: true, color: '#2962ff' },
		{ ratio: 1.618, enabled: false, color: '#673ab7' },
		{ ratio: 2.618, enabled: false, color: '#9c27b0' },
		{ ratio: 3.618, enabled: false, color: '#e91e63' },
		{ ratio: 4.236, enabled: false, color: '#8bc34a' }
	],
	useSingleColor: false,
	singleColor: '#2962ff',
	lineWidth: 1,
	backgroundOpacity: 0.12,
	showTrendline: true,
	showLabels: true,
	showPrices: true,
	labelFormat: 'values',
	labelAlign: 'left',
	extendLeft: false,
	extendRight: false,
	reverse: false
};

export interface FibonacciRetracementDrawing {
	locked: boolean;
	id: string;
	instrument: string;
	type: 'fibonacci_retracement';
	points: DrawingPoints;
	style: FibonacciRetracementStyle;
	createdAt: number;
	updatedAt: number;
}

export interface RayStyle {
	color: string;
	opacity: number;
	lineWidth: number;
	lineStyle: 'solid' | 'dashed' | 'dotted';
}

export const DEFAULT_RAY_STYLE: RayStyle = {
	color: '#2962ff',
	opacity: 1,
	lineWidth: 1,
	lineStyle: 'solid'
};

export interface RayDrawing {
	locked: boolean;
	id: string;
	instrument: string;
	type: 'ray';
	points: DrawingPoints;
	style: RayStyle;
	createdAt: number;
	updatedAt: number;
}

export interface HorizontalLineStyle {
	color: string;
	opacity: number;
	lineWidth: number;
	lineStyle: 'solid' | 'dashed' | 'dotted';
	showPriceLabel: boolean;
}

export const DEFAULT_HORIZONTAL_LINE_STYLE: HorizontalLineStyle = {
	color: '#2962ff',
	opacity: 1,
	lineWidth: 1,
	lineStyle: 'solid',
	showPriceLabel: true
};

export interface HorizontalLineDrawing {
	locked: boolean;
	id: string;
	instrument: string;
	type: 'horizontal_line';
	points: HorizontalLinePoints;
	style: HorizontalLineStyle;
	createdAt: number;
	updatedAt: number;
}

export type Drawing =
	RectangleDrawing | FibonacciRetracementDrawing | RayDrawing | HorizontalLineDrawing;

export interface RectangleDraft {
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
}

export type DrawingDraft = {
	[T in DrawingType]: Pick<Extract<Drawing, { type: T }>, 'type' | 'points' | 'style'>;
}[DrawingType];

export interface CreateRectangleInput {
	instrument: string;
	type: 'rectangle';
	points: RectanglePoints;
	style: RectangleStyle;
}

export type CreateDrawingInput = {
	[T in DrawingType]: Extract<DrawingDraft, { type: T }> & { instrument: string; locked?: boolean };
}[DrawingType];

export interface UpdateRectangleInput {
	locked?: boolean;
	points?: RectanglePoints;
	style?: RectangleStyle;
}

export interface UpdateDrawingInput {
	locked?: boolean;
	points?: Drawing['points'];
	style?: Drawing['style'];
}

export interface DrawingsResponse {
	instrument: string;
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

export function validateDrawingPoints(raw: unknown): ValidationResult<DrawingPoints> {
	if (!Array.isArray(raw) || raw.length !== 2) {
		return { ok: false, error: 'Drawing points must be a 2-element array.' };
	}
	const p1 = validateDrawingPoint(raw[0]);
	if (!p1.ok) return p1;
	const p2 = validateDrawingPoint(raw[1]);
	if (!p2.ok) return p2;
	return { ok: true, value: [p1.value, p2.value] };
}

export function validateRayPoints(raw: unknown): ValidationResult<DrawingPoints> {
	const points = validateDrawingPoints(raw);
	if (!points.ok) return points;
	const [origin, direction] = points.value;
	return origin.time === direction.time && origin.price === direction.price
		? { ok: false, error: 'Ray Origin and Direction point must be different.' }
		: points;
}

export function validateRayStyle(
	raw: unknown,
	fallback: RayStyle = DEFAULT_RAY_STYLE
): ValidationResult<RayStyle> {
	if (raw !== undefined && !isRecord(raw))
		return { ok: false, error: 'Ray style must be an object.' };
	const style = { ...fallback, ...(raw ?? {}) };
	if (!isValidHexColor(style.color))
		return { ok: false, error: 'color must be a 6-digit hex color.' };
	if (!isFiniteInRange(style.opacity, 0, 1))
		return { ok: false, error: 'opacity must be between 0 and 1.' };
	if (!isFiniteInRange(style.lineWidth, 1, 4) || !Number.isInteger(style.lineWidth))
		return { ok: false, error: 'lineWidth must be an integer from 1 to 4.' };
	if (!['solid', 'dashed', 'dotted'].includes(style.lineStyle))
		return { ok: false, error: 'lineStyle must be solid, dashed or dotted.' };
	return {
		ok: true,
		value: {
			color: style.color.toLowerCase(),
			opacity: style.opacity,
			lineWidth: style.lineWidth,
			lineStyle: style.lineStyle
		}
	};
}

export function validateHorizontalLinePoints(raw: unknown): ValidationResult<HorizontalLinePoints> {
	if (!Array.isArray(raw) || raw.length !== 1) {
		return { ok: false, error: 'Horizontal Line points must be a 1-element array.' };
	}
	const p1 = validateDrawingPoint(raw[0]);
	if (!p1.ok) return p1;
	return { ok: true, value: [p1.value] };
}

export function validateHorizontalLineStyle(
	raw: unknown,
	fallback: HorizontalLineStyle = DEFAULT_HORIZONTAL_LINE_STYLE
): ValidationResult<HorizontalLineStyle> {
	if (raw !== undefined && !isRecord(raw))
		return { ok: false, error: 'Horizontal Line style must be an object.' };
	const style = { ...fallback, ...(raw ?? {}) };
	if (!isValidHexColor(style.color))
		return { ok: false, error: 'color must be a 6-digit hex color.' };
	if (!isFiniteInRange(style.opacity, 0, 1))
		return { ok: false, error: 'opacity must be between 0 and 1.' };
	if (!isFiniteInRange(style.lineWidth, 1, 4) || !Number.isInteger(style.lineWidth))
		return { ok: false, error: 'lineWidth must be an integer from 1 to 4.' };
	if (!['solid', 'dashed', 'dotted'].includes(style.lineStyle))
		return { ok: false, error: 'lineStyle must be solid, dashed or dotted.' };
	if (typeof style.showPriceLabel !== 'boolean')
		return { ok: false, error: 'showPriceLabel must be a boolean.' };
	return {
		ok: true,
		value: {
			color: style.color.toLowerCase(),
			opacity: style.opacity,
			lineWidth: style.lineWidth,
			lineStyle: style.lineStyle,
			showPriceLabel: style.showPriceLabel
		}
	};
}

/** @deprecated Use validateDrawingPoints for the shared two-anchor contract. */
export const validateRectanglePoints = validateDrawingPoints;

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

export function validateFibonacciRetracementStyle(
	raw: unknown,
	fallback: FibonacciRetracementStyle = DEFAULT_FIBONACCI_RETRACEMENT_STYLE
): ValidationResult<FibonacciRetracementStyle> {
	if (raw !== undefined && !isRecord(raw))
		return { ok: false, error: 'Fibonacci Retracement style must be an object.' };
	const input = raw ?? {};
	const style = { ...fallback, ...input };
	if (!Array.isArray(style.levels) || style.levels.length > 24)
		return { ok: false, error: 'levels must be an array of at most 24 entries.' };
	const levels: FibonacciLevel[] = [];
	for (const level of style.levels) {
		if (
			!isRecord(level) ||
			typeof level.ratio !== 'number' ||
			!Number.isFinite(level.ratio) ||
			typeof level.enabled !== 'boolean' ||
			!isValidHexColor(level.color)
		)
			return {
				ok: false,
				error: 'Each level requires a finite ratio, enabled boolean and hex color.'
			};
		levels.push({ ratio: level.ratio, enabled: level.enabled, color: level.color.toLowerCase() });
	}
	for (const key of [
		'useSingleColor',
		'showTrendline',
		'showLabels',
		'showPrices',
		'extendLeft',
		'extendRight',
		'reverse'
	] as const) {
		if (typeof style[key] !== 'boolean') return { ok: false, error: `${key} must be a boolean.` };
	}
	if (!isValidHexColor(style.singleColor))
		return { ok: false, error: 'singleColor must be a 6-digit hex color.' };
	if (!isFiniteInRange(style.lineWidth, 1, 4) || !Number.isInteger(style.lineWidth))
		return { ok: false, error: 'lineWidth must be an integer from 1 to 4.' };
	if (!isFiniteInRange(style.backgroundOpacity, 0, 1))
		return { ok: false, error: 'backgroundOpacity must be between 0 and 1.' };
	if (style.labelFormat !== 'values' && style.labelFormat !== 'percent')
		return { ok: false, error: 'Invalid labelFormat.' };
	if (style.labelAlign !== 'left' && style.labelAlign !== 'right')
		return { ok: false, error: 'Invalid labelAlign.' };
	return {
		ok: true,
		value: {
			levels,
			useSingleColor: style.useSingleColor,
			singleColor: style.singleColor.toLowerCase(),
			lineWidth: style.lineWidth,
			backgroundOpacity: style.backgroundOpacity,
			showTrendline: style.showTrendline,
			showLabels: style.showLabels,
			showPrices: style.showPrices,
			labelFormat: style.labelFormat,
			labelAlign: style.labelAlign,
			extendLeft: style.extendLeft,
			extendRight: style.extendRight,
			reverse: style.reverse
		}
	};
}

export function validateCreateDrawingInput(raw: unknown): ValidationResult<CreateDrawingInput> {
	if (!isRecord(raw)) {
		return { ok: false, error: 'Drawing payload must be a JSON object.' };
	}

	if (typeof raw.instrument !== 'string' || raw.instrument.trim().length === 0) {
		return { ok: false, error: 'instrument must be a non-empty string.' };
	}
	const parsedInstrument = parseInstrumentId(raw.instrument);
	const parsedExpression = parsedInstrument ? null : parseResolvedExpression(raw.instrument);
	if (!parsedInstrument && !parsedExpression) {
		return {
			ok: false,
			error: 'instrument must be an exchange-qualified identifier (e.g. KRAKEN:BTC/USD).'
		};
	}
	const instrument = parsedInstrument ? parsedInstrument.id : parsedExpression!.canonical;
	if (raw.locked !== undefined && typeof raw.locked !== 'boolean')
		return { ok: false, error: 'locked must be a boolean.' };
	const locked = raw.locked ?? false;

	switch (raw.type) {
		case 'horizontal_line': {
			const points = validateHorizontalLinePoints(raw.points);
			if (!points.ok) return points;
			const style = validateHorizontalLineStyle(raw.style);
			if (!style.ok) return style;
			return {
				ok: true,
				value: { instrument, locked, type: raw.type, points: points.value, style: style.value }
			};
		}
		case 'ray': {
			const points = validateRayPoints(raw.points);
			if (!points.ok) return points;
			const style = validateRayStyle(raw.style);
			if (!style.ok) return style;
			return {
				ok: true,
				value: { instrument, locked, type: raw.type, points: points.value, style: style.value }
			};
		}
		case 'fibonacci_retracement': {
			const points = validateDrawingPoints(raw.points);
			if (!points.ok) return points;
			const style = validateFibonacciRetracementStyle(raw.style);
			if (!style.ok) return style;
			return {
				ok: true,
				value: { instrument, locked, type: raw.type, points: points.value, style: style.value }
			};
		}
		case 'rectangle': {
			const points = validateDrawingPoints(raw.points);
			if (!points.ok) return points;
			const style = validateRectangleStyle(raw.style);
			if (!style.ok) return style;
			return {
				ok: true,
				value: {
					instrument,
					locked,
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
	if (raw.locked !== undefined && typeof raw.locked !== 'boolean')
		return { ok: false, error: 'locked must be a boolean.' };
	const locked = raw.locked ?? existing.locked;
	if (!hasPoints && !hasStyle && raw.locked === undefined) {
		return { ok: false, error: 'At least one of "points", "style" or "locked" must be provided.' };
	}

	switch (existing.type) {
		case 'horizontal_line': {
			const points = validateHorizontalLinePoints(
				raw.points === undefined ? existing.points : raw.points
			);
			if (!points.ok) return points;
			const style = validateHorizontalLineStyle(raw.style, existing.style);
			if (!style.ok) return style;
			return { ok: true, value: { points: points.value, style: style.value, locked } };
		}
		case 'ray': {
			const points = validateRayPoints(raw.points === undefined ? existing.points : raw.points);
			if (!points.ok) return points;
			const style = validateRayStyle(raw.style, existing.style);
			if (!style.ok) return style;
			return { ok: true, value: { points: points.value, style: style.value, locked } };
		}
		case 'fibonacci_retracement': {
			const points =
				raw.points === undefined
					? { ok: true as const, value: existing.points }
					: validateDrawingPoints(raw.points);
			if (!points.ok) return points;
			const style = validateFibonacciRetracementStyle(raw.style, existing.style);
			if (!style.ok) return style;
			return { ok: true, value: { points: points.value, style: style.value, locked } };
		}
		case 'rectangle':
			return validateUpdateRectangleInput(raw, existing);
	}
}

function validateUpdateRectangleInput(
	raw: Record<string, unknown>,
	existing: RectangleDrawing
): ValidationResult<UpdateRectangleInput> {
	const update: UpdateRectangleInput = {};
	if (typeof raw.locked === 'boolean') update.locked = raw.locked;

	if (raw.points !== undefined) {
		const points = validateDrawingPoints(raw.points);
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
		case 'horizontal_line': {
			const style = validateHorizontalLineStyle(update.style, drawing.style);
			return {
				...drawing,
				locked: update.locked ?? drawing.locked,
				points: update.points ? [{ ...update.points[0] }] : drawing.points,
				style: style.ok ? style.value : drawing.style
			};
		}
		case 'ray': {
			const style = validateRayStyle(update.style, drawing.style);
			return {
				...drawing,
				locked: update.locked ?? drawing.locked,
				points:
					update.points && update.points.length === 2
						? [{ ...update.points[0] }, { ...update.points[1] }]
						: drawing.points,
				style: style.ok ? style.value : drawing.style
			};
		}
		case 'fibonacci_retracement': {
			const style = validateFibonacciRetracementStyle(update.style, drawing.style);
			return {
				...drawing,
				locked: update.locked ?? drawing.locked,
				points:
					update.points && update.points.length === 2
						? [{ ...update.points[0] }, { ...update.points[1] }]
						: drawing.points,
				style: style.ok ? style.value : drawing.style
			};
		}
		case 'rectangle': {
			const style = validateRectangleStyle(update.style, drawing.style);
			return {
				...drawing,
				locked: update.locked ?? drawing.locked,
				points:
					update.points && update.points.length === 2
						? [{ ...update.points[0] }, { ...update.points[1] }]
						: drawing.points,
				style: style.ok ? style.value : drawing.style
			};
		}
	}
}
