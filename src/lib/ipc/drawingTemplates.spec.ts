import { describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE
} from '#lib/types/drawings.ts';
import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import {
	createDrawingTemplateIpc,
	createIpcDrawingTemplateCollection,
	deleteDrawingTemplateIpc,
	listDrawingTemplatesIpc,
	overwriteDrawingTemplateIpc,
	renameDrawingTemplateIpc
} from './drawingTemplates.ts';
import { DesktopIpcError } from './startup.ts';

const RECTANGLE_TEMPLATE: DrawingTemplate<'rectangle'> = {
	id: 'tpl-rect-1',
	type: 'rectangle',
	name: 'Support',
	style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 },
	createdAt: 1704240000000,
	updatedAt: 1704240000000,
	revision: 1
};

const RAY_TEMPLATE: DrawingTemplate<'ray'> = {
	id: 'tpl-ray-1',
	type: 'ray',
	name: 'Trend',
	style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' },
	createdAt: 1704240001000,
	updatedAt: 1704240001000,
	revision: 1
};

const FIB_TEMPLATE: DrawingTemplate<'fibonacci_retracement'> = {
	id: 'tpl-fib-1',
	type: 'fibonacci_retracement',
	name: 'Extensions',
	style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, reverse: true },
	createdAt: 1704240002000,
	updatedAt: 1704240002000,
	revision: 1
};

describe('Desktop Drawing Templates IPC adapter', () => {
	it('invokes list_drawing_templates with explicit type and validates returned templates', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'list_drawing_templates') {
				const type = args?.type;
				if (type === 'rectangle') {
					return Promise.resolve({ type: 'rectangle', templates: [RECTANGLE_TEMPLATE] });
				}
				if (type === 'ray') {
					return Promise.resolve({ type: 'ray', templates: [RAY_TEMPLATE] });
				}
				if (type === 'fibonacci_retracement') {
					return Promise.resolve({ type: 'fibonacci_retracement', templates: [FIB_TEMPLATE] });
				}
			}
			return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
		});

		const response = await listDrawingTemplatesIpc('rectangle', invoke as never);
		expect(invoke).toHaveBeenCalledWith('list_drawing_templates', { type: 'rectangle' });
		expect(response).toEqual({ type: 'rectangle', templates: [RECTANGLE_TEMPLATE] });

		const collection = createIpcDrawingTemplateCollection(invoke as never);
		expect(await collection.list('ray')).toEqual([RAY_TEMPLATE]);
		expect(await collection.list('fibonacci_retracement')).toEqual([FIB_TEMPLATE]);
	});

	it('invokes create, rename, overwrite, and delete with named camelCase arguments', async () => {
		const renamed: DrawingTemplate<'rectangle'> = {
			...RECTANGLE_TEMPLATE,
			name: 'Long-term Support',
			updatedAt: 1704240005000,
			revision: 2
		};
		const overwrittenStyle = { ...RECTANGLE_TEMPLATE.style, borderWidth: 4 };
		const overwritten: DrawingTemplate<'rectangle'> = {
			...renamed,
			style: overwrittenStyle,
			updatedAt: 1704240009000,
			revision: 3
		};

		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'create_drawing_template') return Promise.resolve(RECTANGLE_TEMPLATE);
			if (cmd === 'rename_drawing_template') return Promise.resolve(renamed);
			if (cmd === 'overwrite_drawing_template') return Promise.resolve(overwritten);
			if (cmd === 'delete_drawing_template') return Promise.resolve(null);
			return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
		});

		const collection = createIpcDrawingTemplateCollection(invoke as never);

		const created = await collection.create('rectangle', 'Support', RECTANGLE_TEMPLATE.style);
		expect(invoke).toHaveBeenCalledWith('create_drawing_template', {
			input: {
				type: 'rectangle',
				name: 'Support',
				style: RECTANGLE_TEMPLATE.style
			}
		});
		expect(created).toEqual(RECTANGLE_TEMPLATE);

		const nextRenamed = await collection.rename(created, 'Long-term Support');
		expect(invoke).toHaveBeenCalledWith('rename_drawing_template', {
			id: 'tpl-rect-1',
			name: 'Long-term Support'
		});
		expect(nextRenamed).toEqual(renamed);

		const nextOverwritten = await collection.overwrite(nextRenamed, overwrittenStyle);
		expect(invoke).toHaveBeenCalledWith('overwrite_drawing_template', {
			id: 'tpl-rect-1',
			revision: 2,
			style: overwrittenStyle
		});
		expect(nextOverwritten).toEqual(overwritten);

		await expect(collection.delete(nextOverwritten)).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('delete_drawing_template', {
			id: 'tpl-rect-1',
			revision: 3
		});
	});

	it('preserves canonical conflict and not_found IpcError codes without retrying mutations', async () => {
		const nameConflict = vi.fn().mockRejectedValue({
			code: 'template_name_conflict',
			message:
				'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
		});
		await expect(
			createDrawingTemplateIpc(
				{ type: 'rectangle', name: 'Support', style: RECTANGLE_TEMPLATE.style },
				nameConflict
			)
		).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'template_name_conflict'
		});
		expect(nameConflict).toHaveBeenCalledTimes(1);

		const revisionConflict = vi.fn().mockRejectedValue({
			code: 'template_revision_conflict',
			message: 'Drawing Template changed. Refresh templates and retry.'
		});
		await expect(
			overwriteDrawingTemplateIpc('tpl-rect-1', 1, RECTANGLE_TEMPLATE.style, revisionConflict)
		).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'template_revision_conflict'
		});
		expect(revisionConflict).toHaveBeenCalledTimes(1);

		const notFound = vi.fn().mockRejectedValue({
			code: 'not_found',
			message: 'Drawing Template no longer exists. Refresh templates and retry.'
		});
		await expect(deleteDrawingTemplateIpc('tpl-rect-1', 2, notFound)).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'not_found'
		});
		expect(notFound).toHaveBeenCalledTimes(1);

		const renameNotFound = vi.fn().mockRejectedValue({
			code: 'not_found',
			message: 'Drawing Template no longer exists. Refresh templates before retrying.'
		});
		await expect(renameDrawingTemplateIpc('missing', 'New', renameNotFound)).rejects.toMatchObject({
			code: 'not_found'
		});
		expect(renameNotFound).toHaveBeenCalledTimes(1);
	});

	it('rejects malformed payloads with internal DesktopIpcError', async () => {
		const badList = vi.fn().mockResolvedValue({ type: 'rectangle', templates: [{}] });
		await expect(listDrawingTemplatesIpc('rectangle', badList)).rejects.toBeInstanceOf(
			DesktopIpcError
		);

		const badRevision = vi.fn().mockResolvedValue({ ...RECTANGLE_TEMPLATE, revision: 0 });
		await expect(
			createDrawingTemplateIpc(
				{ type: 'rectangle', name: 'Support', style: RECTANGLE_TEMPLATE.style },
				badRevision
			)
		).rejects.toBeInstanceOf(DesktopIpcError);

		const badDelete = vi.fn().mockResolvedValue({ unexpected: true });
		await expect(deleteDrawingTemplateIpc('tpl-rect-1', 1, badDelete)).rejects.toBeInstanceOf(
			DesktopIpcError
		);
	});
});
