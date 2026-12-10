import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { handleDeleteDrawingTemplate, handlePutDrawingTemplate } from './handler';

const service = createDrawingTemplateService({ db });
export const PUT: RequestHandler = ({ params, request }) =>
	handlePutDrawingTemplate(params.id, request, service);

export const DELETE: RequestHandler = ({ params, request }) =>
	handleDeleteDrawingTemplate(params.id, request, service);
