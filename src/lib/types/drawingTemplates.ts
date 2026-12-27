import {
	DRAWING_TYPES,
	DEFAULT_HORIZONTAL_LINE_STYLE,
	validateHorizontalLineStyle,
	DEFAULT_RAY_STYLE,
	validateRayStyle,
	DEFAULT_RECTANGLE_STYLE,
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	validateRectangleStyle,
	validateFibonacciRetracementStyle,
	type Drawing,
	type DrawingType,
	type ValidationResult
} from './drawings';

export type DrawingStyleByType = { [T in DrawingType]: Extract<Drawing, { type: T }>['style'] };

/** Templates contain settings only. Type and identity remain stable across mutations. */
export type DrawingTemplate<T extends DrawingType = DrawingType> = {
	[K in T]: {
		readonly id: string;
		readonly type: K;
		name: string;
		style: DrawingStyleByType[K];
		createdAt: number;
		updatedAt: number;
		/** Every successful mutation must increment this value atomically. */
		revision: number;
	};
}[T];

export type CreateDrawingTemplateInput<T extends DrawingType = DrawingType> = {
	[K in T]: Pick<DrawingTemplate<K>, 'type' | 'name' | 'style'>;
}[T];

export interface DrawingTemplatesResponse<T extends DrawingType = DrawingType> {
	type: T;
	templates: DrawingTemplate<T>[];
}

export function isDrawingType(raw: unknown): raw is DrawingType {
	return DRAWING_TYPES.some((type) => type === raw);
}

export function validateDrawingTemplateName(raw: unknown): ValidationResult<string> {
	return typeof raw === 'string' && raw.trim().length > 0
		? { ok: true, value: raw.trim() }
		: { ok: false, error: 'Drawing Template name must not be empty.' };
}

export function validateCreateDrawingTemplateInput(
	raw: unknown
): ValidationResult<CreateDrawingTemplateInput> {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
		return { ok: false, error: 'Drawing Template payload must be a JSON object.' };
	const input = raw as Record<string, unknown>;
	if (!isDrawingType(input.type)) return { ok: false, error: 'Unsupported Drawing Template type.' };
	const name = validateDrawingTemplateName(input.name);
	if (!name.ok) return name;
	if (Object.keys(input).some((key) => !['type', 'name', 'style'].includes(key)))
		return {
			ok: false,
			error: 'Drawing Templates accept only type, name and complete style settings.'
		};
	const expected = Object.keys(
		{
			rectangle: DEFAULT_RECTANGLE_STYLE,
			fibonacci_retracement: DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			ray: DEFAULT_RAY_STYLE,
			horizontal_line: DEFAULT_HORIZONTAL_LINE_STYLE
		}[input.type]
	);
	if (typeof input.style !== 'object' || input.style === null || Array.isArray(input.style))
		return { ok: false, error: 'Complete Drawing Template style settings are required.' };
	const settings = input.style as Record<string, unknown>;
	if (
		expected.some((key) => settings[key] === undefined || settings[key] === null) ||
		Object.keys(settings).some((key) => !expected.includes(key))
	)
		return {
			ok: false,
			error: 'Complete, compatible Drawing Template style settings are required.'
		};
	switch (input.type) {
		case 'horizontal_line': {
			const style = validateHorizontalLineStyle(settings);
			return style.ok
				? { ok: true, value: { type: input.type, name: name.value, style: style.value } }
				: style;
		}
		case 'ray': {
			const style = validateRayStyle(settings);
			return style.ok
				? { ok: true, value: { type: input.type, name: name.value, style: style.value } }
				: style;
		}
		case 'rectangle': {
			const style = validateRectangleStyle(settings);
			return style.ok
				? { ok: true, value: { type: input.type, name: name.value, style: style.value } }
				: style;
		}
		case 'fibonacci_retracement': {
			const style = validateFibonacciRetracementStyle(settings);
			return style.ok
				? { ok: true, value: { type: input.type, name: name.value, style: style.value } }
				: style;
		}
	}
}
