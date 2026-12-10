import { json } from '@sveltejs/kit';
import {
	DrawingTemplateNameConflictError,
	type DrawingTemplateService
} from '#lib/server/drawing-templates/service.ts';
import { isDrawingType, validateCreateDrawingTemplateInput } from '#lib/types/drawingTemplates.ts';

export function handleGetDrawingTemplates(url: URL, service: DrawingTemplateService): Response {
	const type = url.searchParams.get('type');
	if (!isDrawingType(type))
		return json({ error: 'A supported Drawing Template type is required.' }, { status: 400 });
	return json({ type, templates: service.listByType(type) });
}

export async function handlePostDrawingTemplate(
	request: Request,
	service: DrawingTemplateService
): Promise<Response> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
	}
	const validated = validateCreateDrawingTemplateInput(body);
	if (!validated.ok) return json({ error: validated.error }, { status: 400 });
	try {
		return json(service.create(validated.value), { status: 201 });
	} catch (error) {
		if (error instanceof DrawingTemplateNameConflictError)
			return json({ error: error.message }, { status: 409 });
		throw error;
	}
}
