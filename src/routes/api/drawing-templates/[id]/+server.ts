import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { handlePatchDrawingTemplate } from './handler';

const service = createDrawingTemplateService({ db });
export const PATCH: RequestHandler = ({ params, request }) =>
	handlePatchDrawingTemplate(params.id, request, service);
