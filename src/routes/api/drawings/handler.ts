import { json } from '@sveltejs/kit';
import type { DrawingService } from '#lib/server/drawings/service.ts';
import { validateCreateDrawingInput } from '#lib/types/drawings.ts';
import { parseInstrumentId } from '#lib/types/market.ts';

export function handleGetDrawings(url: URL, service: DrawingService): Response {
	const rawInstrument = url.searchParams.get('instrument');
	if (!rawInstrument || rawInstrument.trim().length === 0) {
		return json({ error: 'Missing required "instrument" query parameter.' }, { status: 400 });
	}

	const parsed = parseInstrumentId(rawInstrument);
	if (!parsed) {
		return json(
			{ error: 'Invalid instrument. Expected EXCHANGE:SYMBOL (e.g. KRAKEN:BTC/USD).' },
			{ status: 400 }
		);
	}
	const instrument = parsed.id;
	const drawings = service.listByInstrument(instrument);
	return json({ instrument, drawings }, { status: 200 });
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
