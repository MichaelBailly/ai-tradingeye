import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
import { DRAWING_TYPES, type DrawingType } from '#lib/types/drawings.ts';
import type {
	CreateDrawingTemplateInput,
	DrawingStyleByType,
	DrawingTemplate,
	DrawingTemplatesResponse
} from '#lib/types/drawingTemplates.ts';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type { TauriInvoke } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDrawingTemplate(value: unknown): value is DrawingTemplate {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' &&
		value.id.length > 0 &&
		typeof value.type === 'string' &&
		(DRAWING_TYPES as readonly string[]).includes(value.type) &&
		typeof value.name === 'string' &&
		value.name.trim().length > 0 &&
		isRecord(value.style) &&
		typeof value.createdAt === 'number' &&
		Number.isFinite(value.createdAt) &&
		typeof value.updatedAt === 'number' &&
		Number.isFinite(value.updatedAt) &&
		typeof value.revision === 'number' &&
		Number.isSafeInteger(value.revision) &&
		value.revision >= 1
	);
}

function isDrawingTemplatesResponse<T extends DrawingType>(
	value: unknown,
	expectedType: T
): value is DrawingTemplatesResponse<T> {
	if (!isRecord(value)) return false;
	return (
		value.type === expectedType &&
		Array.isArray(value.templates) &&
		value.templates.every(
			(template) => isDrawingTemplate(template) && template.type === expectedType
		)
	);
}

async function invokeTemplateCommand<T>(
	cmd: string,
	args: Record<string, unknown>,
	invokeFn: TauriInvoke
): Promise<T> {
	try {
		return await invokeFn<T>(cmd, args);
	} catch (error) {
		const normalized = normalizeIpcError(error);
		throw new DesktopIpcError(normalized.code, normalized.message);
	}
}

export async function listDrawingTemplatesIpc<T extends DrawingType>(
	type: T,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<DrawingTemplatesResponse<T>> {
	const raw = await invokeTemplateCommand<unknown>('list_drawing_templates', { type }, invokeFn);
	if (!isDrawingTemplatesResponse(raw, type)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid drawing templates response payload received from desktop backend.'
		);
	}
	return raw;
}

export async function createDrawingTemplateIpc<T extends DrawingType>(
	input: CreateDrawingTemplateInput<T>,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<DrawingTemplate<T>> {
	const raw = await invokeTemplateCommand<unknown>('create_drawing_template', { input }, invokeFn);
	if (!isDrawingTemplate(raw) || raw.type !== input.type) {
		throw new DesktopIpcError(
			'internal',
			'Invalid drawing template payload received from desktop backend.'
		);
	}
	return raw as DrawingTemplate<T>;
}

export async function renameDrawingTemplateIpc<T extends DrawingType>(
	id: string,
	name: string,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<DrawingTemplate<T>> {
	const raw = await invokeTemplateCommand<unknown>(
		'rename_drawing_template',
		{ id, name },
		invokeFn
	);
	if (!isDrawingTemplate(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid drawing template payload received from desktop backend.'
		);
	}
	return raw as DrawingTemplate<T>;
}

export async function overwriteDrawingTemplateIpc<T extends DrawingType>(
	id: string,
	revision: number,
	style: DrawingStyleByType[T],
	invokeFn: TauriInvoke = tauriInvoke
): Promise<DrawingTemplate<T>> {
	const raw = await invokeTemplateCommand<unknown>(
		'overwrite_drawing_template',
		{ id, revision, style },
		invokeFn
	);
	if (!isDrawingTemplate(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid drawing template payload received from desktop backend.'
		);
	}
	return raw as DrawingTemplate<T>;
}

export async function deleteDrawingTemplateIpc(
	id: string,
	revision: number,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<void> {
	const raw = await invokeTemplateCommand<unknown>(
		'delete_drawing_template',
		{ id, revision },
		invokeFn
	);
	if (raw !== null && raw !== undefined) {
		throw new DesktopIpcError(
			'internal',
			'Invalid delete drawing template response received from desktop backend.'
		);
	}
}

/**
 * Typed Tauri IPC collection adapter for Drawing Templates.
 * Never retries uncertain create/rename/overwrite/delete mutations automatically.
 */
export function createIpcDrawingTemplateCollection(
	invokeFn: TauriInvoke = tauriInvoke
): DrawingTemplateCollection {
	return {
		async list<T extends DrawingType>(type: T): Promise<DrawingTemplate<T>[]> {
			const response = await listDrawingTemplatesIpc(type, invokeFn);
			return response.templates;
		},
		create<T extends DrawingType>(
			type: T,
			name: string,
			style: DrawingStyleByType[T]
		): Promise<DrawingTemplate<T>> {
			return createDrawingTemplateIpc({ type, name, style }, invokeFn);
		},
		rename<T extends DrawingType>(
			template: DrawingTemplate<T>,
			name: string
		): Promise<DrawingTemplate<T>> {
			return renameDrawingTemplateIpc<T>(template.id, name, invokeFn);
		},
		overwrite<T extends DrawingType>(
			target: DrawingTemplate<T>,
			style: DrawingStyleByType[T]
		): Promise<DrawingTemplate<T>> {
			return overwriteDrawingTemplateIpc<T>(target.id, target.revision, style, invokeFn);
		},
		delete(target: Pick<DrawingTemplate, 'id' | 'revision'>): Promise<void> {
			return deleteDrawingTemplateIpc(target.id, target.revision, invokeFn);
		}
	};
}
