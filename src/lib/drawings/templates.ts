import type { DrawingType } from '#lib/types/drawings.ts';
import type {
	DrawingStyleByType,
	DrawingTemplate,
	DrawingTemplatesResponse
} from '#lib/types/drawingTemplates.ts';

export interface DrawingTemplateCollection {
	list<T extends DrawingType>(type: T): Promise<DrawingTemplate<T>[]>;
	create<T extends DrawingType>(
		type: T,
		name: string,
		style: DrawingStyleByType[T]
	): Promise<DrawingTemplate<T>>;
	rename<T extends DrawingType>(
		template: DrawingTemplate<T>,
		name: string
	): Promise<DrawingTemplate<T>>;
	overwrite<T extends DrawingType>(
		target: DrawingTemplate<T>,
		style: DrawingStyleByType[T]
	): Promise<DrawingTemplate<T>>;
	delete(target: Pick<DrawingTemplate, 'id' | 'revision'>): Promise<void>;
}

/** Named database snapshots, separate from Drawing persistence and browser defaults. */
export function createHttpDrawingTemplateCollection(
	request: typeof fetch = (...args) => fetch(...args)
): DrawingTemplateCollection {
	async function responseBody(response: Response, failure: string): Promise<unknown> {
		if (response.ok) return response.json();
		let message = failure;
		try {
			const body: unknown = await response.json();
			if (
				typeof body === 'object' &&
				body !== null &&
				'error' in body &&
				typeof body.error === 'string'
			)
				message = body.error;
		} catch {
			/* Non-JSON failures still provide a retryable message. */
		}
		throw new Error(message);
	}
	return {
		async list<T extends DrawingType>(type: T): Promise<DrawingTemplate<T>[]> {
			const response = await request(`/api/drawing-templates?${new URLSearchParams({ type })}`);
			const payload = (await responseBody(
				response,
				'Unable to load Drawing Templates. Refresh to retry.'
			)) as DrawingTemplatesResponse<T>;
			return payload.templates.filter((template) => template.type === type);
		},
		async overwrite<T extends DrawingType>(
			target: DrawingTemplate<T>,
			style: DrawingStyleByType[T]
		): Promise<DrawingTemplate<T>> {
			const response = await request(`/api/drawing-templates/${encodeURIComponent(target.id)}`, {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: target.revision, style })
			});
			return (await responseBody(
				response,
				'Unable to overwrite Drawing Template. Please retry.'
			)) as DrawingTemplate<T>;
		},
		async delete(target: Pick<DrawingTemplate, 'id' | 'revision'>): Promise<void> {
			const response = await request(`/api/drawing-templates/${encodeURIComponent(target.id)}`, {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: target.revision })
			});
			if (!response.ok)
				await responseBody(response, 'Unable to delete Drawing Template. Please retry.');
		},
		async rename<T extends DrawingType>(
			template: DrawingTemplate<T>,
			name: string
		): Promise<DrawingTemplate<T>> {
			const response = await request(`/api/drawing-templates/${encodeURIComponent(template.id)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name })
			});
			return (await responseBody(
				response,
				'Unable to rename Drawing Template. Please retry.'
			)) as DrawingTemplate<T>;
		},
		async create<T extends DrawingType>(
			type: T,
			name: string,
			style: DrawingStyleByType[T]
		): Promise<DrawingTemplate<T>> {
			const response = await request('/api/drawing-templates', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ type, name, style })
			});
			return (await responseBody(
				response,
				'Unable to save Drawing Template. Please retry.'
			)) as DrawingTemplate<T>;
		}
	};
}
