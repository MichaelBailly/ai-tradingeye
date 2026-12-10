import type { RequestHandler } from './$types';
import { db } from '#lib/server/db/index.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { handleGetDrawingTemplates, handlePostDrawingTemplate } from './handler';

const service = createDrawingTemplateService({ db });
export const GET: RequestHandler = ({ url }) => handleGetDrawingTemplates(url, service);
export const POST: RequestHandler = ({ request }) => handlePostDrawingTemplate(request, service);
