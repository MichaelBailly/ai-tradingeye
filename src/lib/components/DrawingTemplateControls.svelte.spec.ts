import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import { loadDefaultRectangleStyle } from '#lib/chart/preferences.ts';
import { createDrawingEditing, type DrawingPersistence } from '#lib/drawings/editing.ts';
import { createIpcDrawingTemplateCollection } from '#lib/ipc/drawingTemplates.ts';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import {
	DEFAULT_RECTANGLE_STYLE,
	type Drawing,
	type RectangleDrawing,
	type RectangleStyle,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import { get } from 'svelte/store';
import DrawingTemplateControls from './DrawingTemplateControls.svelte';

function createMemoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		}
	};
}

function createFakeTemplateIpc(initial: DrawingTemplate<'rectangle'>[] = []) {
	const templates = initial.map((t) => structuredClone(t));
	let nextId = templates.length + 1;

	const sortTemplates = () => {
		templates.sort((a, b) => {
			const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
			return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
		});
	};
	sortTemplates();

	const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
		if (cmd === 'list_drawing_templates') {
			return Promise.resolve({
				type: args?.type,
				templates: templates.map((t) => structuredClone(t))
			});
		}
		if (cmd === 'create_drawing_template') {
			const input = args?.input as {
				type: 'rectangle';
				name: string;
				style: RectangleStyle;
			};
			const trimmed = input.name.trim();
			const normalized = trimmed.toLowerCase();
			if (templates.some((t) => t.name.toLowerCase() === normalized)) {
				return Promise.reject(
					new DesktopIpcError(
						'template_name_conflict',
						'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
					)
				);
			}
			const created: DrawingTemplate<'rectangle'> = {
				id: `tpl-${nextId++}`,
				type: input.type,
				name: trimmed,
				style: structuredClone(input.style),
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			};
			templates.push(created);
			sortTemplates();
			return Promise.resolve(structuredClone(created));
		}
		if (cmd === 'rename_drawing_template') {
			const id = args?.id as string;
			const trimmed = (args?.name as string).trim();
			const normalized = trimmed.toLowerCase();
			const target = templates.find((t) => t.id === id);
			if (!target) {
				return Promise.reject(
					new DesktopIpcError(
						'not_found',
						'Drawing Template no longer exists. Refresh templates before retrying.'
					)
				);
			}
			if (templates.some((t) => t.id !== id && t.name.toLowerCase() === normalized)) {
				return Promise.reject(
					new DesktopIpcError(
						'template_name_conflict',
						'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
					)
				);
			}
			target.name = trimmed;
			target.revision += 1;
			target.updatedAt += 100;
			sortTemplates();
			return Promise.resolve(structuredClone(target));
		}
		if (cmd === 'overwrite_drawing_template') {
			const id = args?.id as string;
			const revision = args?.revision as number;
			const style = args?.style as RectangleStyle;
			const target = templates.find((t) => t.id === id);
			if (!target) {
				return Promise.reject(
					new DesktopIpcError(
						'not_found',
						'Drawing Template no longer exists. Refresh templates and retry.'
					)
				);
			}
			if (target.revision !== revision) {
				return Promise.reject(
					new DesktopIpcError(
						'template_revision_conflict',
						'Drawing Template changed. Refresh templates and retry.'
					)
				);
			}
			target.style = structuredClone(style);
			target.revision += 1;
			target.updatedAt += 100;
			return Promise.resolve(structuredClone(target));
		}
		if (cmd === 'delete_drawing_template') {
			const id = args?.id as string;
			const revision = args?.revision as number;
			const index = templates.findIndex((t) => t.id === id);
			if (index === -1) {
				return Promise.reject(
					new DesktopIpcError(
						'not_found',
						'Drawing Template no longer exists. Refresh templates and retry.'
					)
				);
			}
			if (templates[index].revision !== revision) {
				return Promise.reject(
					new DesktopIpcError(
						'template_revision_conflict',
						'Drawing Template changed. Refresh templates and retry.'
					)
				);
			}
			templates.splice(index, 1);
			return Promise.resolve(null);
		}
		return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
	});

	return {
		invoke,
		mutateExternally(fn: (list: DrawingTemplate<'rectangle'>[]) => void) {
			fn(templates);
		}
	};
}

describe('DrawingTemplateControls with desktop IPC adapter', () => {
	it('saves, applies, renames, confirms overwrite, and confirms delete while preserving copy independence and updating last-used defaults', async () => {
		const fake = createFakeTemplateIpc();
		const collection = createIpcDrawingTemplateCollection(fake.invoke as never);
		const storage = createMemoryStorage();

		const initialAnchors: RectangleDrawing['points'] = [
			{ time: 1704067200, price: 42000 },
			{ time: 1704240000, price: 44500 }
		];
		const drawing: RectangleDrawing = {
			locked: false,
			id: 'rect-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: structuredClone(initialAnchors),
			style: {
				...DEFAULT_RECTANGLE_STYLE,
				borderColor: '#ab47bc',
				borderWidth: 3,
				fillColor: '#26c6da',
				fillOpacity: 0.4
			},
			createdAt: 1000,
			updatedAt: 1000
		};
		const updatedCalls: Drawing['style'][] = [];
		const persistence: DrawingPersistence = {
			load: vi.fn().mockResolvedValue([drawing]),
			create: vi.fn(),
			update: vi.fn((_id: string, patch: UpdateDrawingInput) => {
				if (patch.style) updatedCalls.push(structuredClone(patch.style as RectangleStyle));
				return Promise.resolve({
					...drawing,
					...patch,
					style: (patch.style as RectangleStyle | undefined) ?? drawing.style
				} as RectangleDrawing);
			}),
			delete: vi.fn()
		};
		const editing = createDrawingEditing({
			instrument: 'KRAKEN:BTC/USD',
			drawings: [drawing],
			persistence,
			storage
		});

		const styleToSave: RectangleStyle = {
			borderColor: '#ff9800',
			borderOpacity: 0.9,
			borderWidth: 4,
			fillColor: '#4caf50',
			fillOpacity: 0.35
		};

		const onApply = (template: DrawingTemplate) => {
			void editing.applyTemplate('rect-1', template);
		};

		const view = await render(DrawingTemplateControls, {
			props: {
				type: 'rectangle',
				style: styleToSave,
				collection,
				onApply
			}
		});

		await expect.element(page.getByText(/No Drawing Templates yet/i)).toBeVisible();

		// 1. Save a new template
		await page.getByLabelText('Drawing Template name').fill('  Support Zone  ');
		await page.getByRole('button', { name: 'Save as template' }).click();
		await expect.element(page.getByText('Drawing Template “Support Zone” saved.')).toBeVisible();

		// 2. Duplicate name shows conflict error
		await page.getByLabelText('Drawing Template name').fill('support zone');
		await page.getByRole('button', { name: 'Save as template' }).click();
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent(
				'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
			);

		// 3. Apply template: preserves anchors, copies style, updates last-used defaults
		await page.getByRole('button', { name: 'Apply template' }).click();
		await vi.waitFor(() => {
			const current = get(editing).drawings[0] as RectangleDrawing;
			expect(current.style).toEqual(styleToSave);
			expect(current.points).toEqual(initialAnchors);
		});
		expect(loadDefaultRectangleStyle(storage)).toEqual(styleToSave);

		// 4. Rename template
		await page.getByRole('button', { name: 'Rename template' }).click();
		await page.getByLabelText('New Drawing Template name').fill('Demand Zone');
		await page.getByRole('button', { name: 'Save name' }).click();
		await expect
			.element(page.getByText('Drawing Template renamed to “Demand Zone”.'))
			.toBeVisible();

		// 5. Overwrite template with new style (requires confirmation)
		const overwrittenStyle: RectangleStyle = {
			borderColor: '#123456',
			borderOpacity: 0.5,
			borderWidth: 1,
			fillColor: '#654321',
			fillOpacity: 0.1
		};
		await view.rerender({
			type: 'rectangle',
			style: overwrittenStyle,
			collection,
			onApply
		});
		await page.getByRole('button', { name: 'Overwrite template' }).click();
		await expect
			.element(page.getByRole('alertdialog', { name: /Overwrite Drawing Template “Demand Zone”/i }))
			.toBeVisible();
		await page.getByRole('button', { name: 'Confirm overwrite' }).click();
		await expect
			.element(page.getByText('Drawing Template “Demand Zone” overwritten.'))
			.toBeVisible();

		// Copy independence: overwriting the template did NOT change the already-styled Drawing
		expect((get(editing).drawings[0] as RectangleDrawing).style).toEqual(styleToSave);

		// 6. Delete template (requires confirmation)
		await page.getByRole('button', { name: 'Delete template' }).click();
		await expect
			.element(page.getByRole('alertdialog', { name: /Delete Drawing Template “Demand Zone”/i }))
			.toBeVisible();
		await page.getByRole('button', { name: 'Confirm delete' }).click();
		await expect.element(page.getByText('Drawing Template “Demand Zone” deleted.')).toBeVisible();
		await expect.element(page.getByText(/No Drawing Templates yet/i)).toBeVisible();

		// Copy independence: deleting the template did NOT change the already-styled Drawing
		expect((get(editing).drawings[0] as RectangleDrawing).style).toEqual(styleToSave);
		expect(updatedCalls).toEqual([styleToSave]);
	});

	it('surfaces revision conflict errors and recovers after manual Refresh templates', async () => {
		const initial: DrawingTemplate<'rectangle'> = {
			id: 'tpl-1',
			type: 'rectangle',
			name: 'Support',
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1000,
			updatedAt: 1000,
			revision: 1
		};
		const fake = createFakeTemplateIpc([initial]);
		const collection = createIpcDrawingTemplateCollection(fake.invoke as never);

		await render(DrawingTemplateControls, {
			props: {
				type: 'rectangle',
				style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 },
				collection,
				onApply: vi.fn()
			}
		});

		const select = page.getByLabelText('Drawing Template');
		await expect.element(select).toBeVisible();
		await select.selectOptions('tpl-1');

		// Simulate another caller bumping revision to 2 while dialog stays open
		fake.mutateExternally((list) => {
			list[0].revision = 2;
		});

		await page.getByRole('button', { name: 'Overwrite template' }).click();
		await page.getByRole('button', { name: 'Confirm overwrite' }).click();

		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('Drawing Template changed. Refresh templates and retry.');

		// Refresh templates loads revision 2, then overwrite succeeds
		await page.getByRole('button', { name: 'Refresh templates' }).click();
		await page.getByRole('button', { name: 'Overwrite template' }).click();
		await page.getByRole('button', { name: 'Confirm overwrite' }).click();

		await expect.element(page.getByText('Drawing Template “Support” overwritten.')).toBeVisible();
	});

	it('surfaces initial load errors and recovers on Refresh templates', async () => {
		let failFirst = true;
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'list_drawing_templates') {
				if (failFirst) {
					failFirst = false;
					return Promise.reject(
						new DesktopIpcError('storage_failure', 'Local storage read failed.')
					);
				}
				return Promise.resolve({ type: 'rectangle', templates: [] });
			}
			return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
		});
		const collection = createIpcDrawingTemplateCollection(invoke as never);

		await render(DrawingTemplateControls, {
			props: {
				type: 'rectangle',
				style: { ...DEFAULT_RECTANGLE_STYLE },
				collection,
				onApply: vi.fn()
			}
		});

		await expect.element(page.getByRole('alert')).toHaveTextContent('Local storage read failed.');

		await page.getByRole('button', { name: 'Refresh templates' }).click();
		await expect.element(page.getByText(/No Drawing Templates yet/i)).toBeVisible();
	});
});
