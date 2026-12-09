import { json } from '@sveltejs/kit';
import type { DrawingService } from '#lib/server/drawings/service.ts';
import { validateCreateDrawingInput } from '#lib/types/drawings.ts';
import { normalizePairParam } from '#lib/types/market.ts';

export function handleGetDrawings(url: URL, service: DrawingService): Response {
	const rawPair = url.searchParams.get('pair');
	if (!rawPair || rawPair.trim().length === 0) {
		return json({ error: 'Missing required "pair" query parameter.' }, { status: 400 });
	}

	const pair = normalizePairParam(rawPair);
	const drawings = service.listByPair(pair);
	return json({ pair, drawings }, { status: 200 });
}

export async function handlePostDrawing(
	request: Request,
	service: DrawingService
): Promise<Response> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
	}

	const validated = validateCreateDrawingInput(body);
	if (!validated.ok) {
		return json({ error: validated.error }, { status: 400 });
	}

	const created = service.create(validated.value);
	return json(created, { status: 201 });
}
