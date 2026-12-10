import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleGetDrawings, handlePostDrawing } from './handler';

const drawingService = createDrawingService({ db });

export const GET: RequestHandler = ({ url }) => {
	return handleGetDrawings(url, drawingService);
};

export const POST: RequestHandler = async ({ request }) => {
	return handlePostDrawing(request, drawingService);
};
