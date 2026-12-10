import { json } from '@sveltejs/kit';
import type { DrawingService } from '#lib/server/drawings/service.ts';
import { validateUpdateDrawingInput } from '#lib/types/drawings.ts';

export async function handlePatchDrawing(
	id: string,
	request: Request,
	service: DrawingService
): Promise<Response> {
	if (!id || id.trim().length === 0) {
		return json({ error: 'Missing drawing ID.' }, { status: 400 });
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
	}

	const existing = service.getById(id);
	if (!existing) {
		return json({ error: 'Drawing not found.' }, { status: 404 });
	}

	const validated = validateUpdateDrawingInput(body, existing);
	if (!validated.ok) {
		return json({ error: validated.error }, { status: 400 });
	}

	const updated = service.update(id, validated.value);
	if (!updated) {
		return json({ error: 'Drawing not found.' }, { status: 404 });
	}

	return json(updated, { status: 200 });
}

export function handleDeleteDrawing(id: string, service: DrawingService): Response {
	if (!id || id.trim().length === 0) {
		return json({ error: 'Missing drawing ID.' }, { status: 400 });
	}

	const deleted = service.delete(id);
	if (!deleted) {
		return json({ error: 'Drawing not found.' }, { status: 404 });
	}

	return new Response(null, { status: 204 });
}
