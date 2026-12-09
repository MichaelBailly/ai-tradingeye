import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleDeleteDrawing, handlePatchDrawing } from './handler';

const drawingService = createDrawingService({ db });

export const PATCH: RequestHandler = async ({ params, request }) => {
	return handlePatchDrawing(params.id, request, drawingService);
};

export const DELETE: RequestHandler = ({ params }) => {
	return handleDeleteDrawing(params.id, drawingService);
};
