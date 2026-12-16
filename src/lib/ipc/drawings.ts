import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import {
	DRAWING_TYPES,
	type CreateDrawingInput,
	type Drawing,
	type DrawingsResponse,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { DesktopIpcError, normalizeIpcError } from './startup.ts';
import type { TauriInvoke } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDrawingPoint(value: unknown): boolean {
	if (!isRecord(value)) return false;
	return (
		typeof value.time === 'number' &&
		Number.isFinite(value.time) &&
		typeof value.price === 'number' &&
		Number.isFinite(value.price) &&
		value.price > 0
	);
}

function isDrawing(value: unknown): value is Drawing {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === 'string' &&
		value.id.length > 0 &&
		typeof value.instrument === 'string' &&
		value.instrument.length > 0 &&
		typeof value.type === 'string' &&
		(DRAWING_TYPES as readonly string[]).includes(value.type) &&
		Array.isArray(value.points) &&
		value.points.length === 2 &&
		isDrawingPoint(value.points[0]) &&
		isDrawingPoint(value.points[1]) &&
		isRecord(value.style) &&
		typeof value.createdAt === 'number' &&
		Number.isFinite(value.createdAt) &&
		typeof value.updatedAt === 'number' &&
		Number.isFinite(value.updatedAt)
	);
}

function isDrawingsResponse(value: unknown): value is DrawingsResponse {
	if (!isRecord(value)) return false;
	return (
		typeof value.instrument === 'string' &&
		Array.isArray(value.drawings) &&
		value.drawings.every(isDrawing)
	);
}

async function invokeDrawingCommand<T>(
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

export async function listDrawingsIpc(
	instrument: string,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<DrawingsResponse> {
	const raw = await invokeDrawingCommand<unknown>('list_drawings', { instrument }, invokeFn);
	if (!isDrawingsResponse(raw)) {
		throw new DesktopIpcError(
			'internal',
			'Invalid drawings response payload received from desktop backend.'
		);
	}
	return raw;
}

export async function createDrawingIpc(
	input: CreateDrawingInput,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<Drawing> {
	const raw = await invokeDrawingCommand<unknown>('create_drawing', { input }, invokeFn);
	if (!isDrawing(raw)) {
		throw new DesktopIpcError('internal', 'Invalid drawing payload received from desktop backend.');
	}
	return raw;
}

export async function updateDrawingIpc(
	id: string,
	input: UpdateDrawingInput,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<Drawing> {
	const raw = await invokeDrawingCommand<unknown>('update_drawing', { id, input }, invokeFn);
	if (!isDrawing(raw)) {
		throw new DesktopIpcError('internal', 'Invalid drawing payload received from desktop backend.');
	}
	return raw;
}

export async function deleteDrawingIpc(
	id: string,
	invokeFn: TauriInvoke = tauriInvoke
): Promise<void> {
	const raw = await invokeDrawingCommand<unknown>('delete_drawing', { id }, invokeFn);
	if (raw !== null && raw !== undefined) {
		throw new DesktopIpcError(
			'internal',
			'Invalid delete drawing response received from desktop backend.'
		);
	}
}

/**
 * Typed Tauri IPC persistence adapter for Drawing Editing.
 * Never retries uncertain create/update/delete outcomes automatically.
 */
export function createIpcDrawingPersistence(
	invokeFn: TauriInvoke = tauriInvoke
): DrawingPersistence & {
	load(instrument: string, signal?: AbortSignal): Promise<Drawing[]>;
} {
	return {
		async load(instrument) {
			const response = await listDrawingsIpc(instrument, invokeFn);
			return response.drawings;
		},
		create(input) {
			return createDrawingIpc(input, invokeFn);
		},
		update(id, patch) {
			return updateDrawingIpc(id, patch, invokeFn);
		},
		delete(id) {
			return deleteDrawingIpc(id, invokeFn);
		}
	};
}
