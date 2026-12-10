import { json } from '@sveltejs/kit';
import {
	DrawingTemplateNameConflictError,
	type DrawingTemplateService
} from '#lib/server/drawing-templates/service.ts';
import { validateDrawingTemplateName } from '#lib/types/drawingTemplates.ts';

export async function handlePatchDrawingTemplate(
	id: string,
	request: Request,
	service: DrawingTemplateService
): Promise<Response> {
	if (!id || id.trim().length === 0)
		return json({ error: 'Missing Drawing Template ID.' }, { status: 400 });
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
	}
	if (
		typeof body !== 'object' ||
		body === null ||
		Array.isArray(body) ||
		Object.keys(body).some((key) => key !== 'name')
	)
		return json({ error: 'Drawing Template rename accepts only a name.' }, { status: 400 });
	const name = validateDrawingTemplateName('name' in body ? body.name : undefined);
	if (!name.ok) return json({ error: name.error }, { status: 400 });
	try {
		const renamed = service.rename(id, name.value);
		return renamed
			? json(renamed)
			: json(
					{ error: 'Drawing Template no longer exists. Refresh templates before retrying.' },
					{ status: 404 }
				);
	} catch (error) {
		if (error instanceof DrawingTemplateNameConflictError)
			return json({ error: error.message }, { status: 409 });
		throw error;
	}
}
