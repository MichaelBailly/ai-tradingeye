import { json } from '@sveltejs/kit';
import {
	DrawingTemplateMutationError,
	type DrawingTemplateService
} from '#lib/server/drawing-templates/service.ts';

async function handleMutation(
	id: string,
	request: Request,
	service: DrawingTemplateService,
	action: 'overwrite' | 'delete'
): Promise<Response> {
	if (!id || !id.trim()) return json({ error: 'Missing Drawing Template ID.' }, { status: 400 });
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
	}
	if (typeof body !== 'object' || body === null || Array.isArray(body))
		return json({ error: 'Drawing Template payload must be a JSON object.' }, { status: 400 });
	const input = body as Record<string, unknown>;
	if (!Number.isSafeInteger(input.revision) || (input.revision as number) < 1)
		return json({ error: 'A loaded Drawing Template revision is required.' }, { status: 400 });
	const allowed = action === 'overwrite' ? ['revision', 'style'] : ['revision'];
	if (Object.keys(input).some((key) => !allowed.includes(key)))
		return json(
			{
				error:
					action === 'overwrite'
						? 'Overwrite accepts only revision and complete style settings.'
						: 'Delete accepts only the loaded revision.'
			},
			{ status: 400 }
		);
	try {
		if (action === 'overwrite')
			return json(service.overwrite(id, input.revision as number, input.style));
		service.delete(id, input.revision as number);
		return new Response(null, { status: 204 });
	} catch (error) {
		if (error instanceof DrawingTemplateMutationError)
			return json({ error: error.message }, { status: error.status });
		throw error;
	}
}

export function handlePutDrawingTemplate(
	id: string,
	request: Request,
	service: DrawingTemplateService
): Promise<Response> {
	return handleMutation(id, request, service, 'overwrite');
}

export function handleDeleteDrawingTemplate(
	id: string,
	request: Request,
	service: DrawingTemplateService
): Promise<Response> {
	return handleMutation(id, request, service, 'delete');
}
