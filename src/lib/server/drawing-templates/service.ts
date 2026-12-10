import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { drawingTemplates } from '#lib/server/db/schema.ts';
import type { DrawingType } from '#lib/types/drawings.ts';
import {
	validateCreateDrawingTemplateInput,
	type CreateDrawingTemplateInput,
	type DrawingTemplate
} from '#lib/types/drawingTemplates.ts';

export interface DrawingTemplateService {
	listByType(type: DrawingType): DrawingTemplate[];
	create(input: CreateDrawingTemplateInput): DrawingTemplate;
	overwrite(id: string, revision: number, style: unknown): DrawingTemplate;
	delete(id: string, revision: number): void;
	rename(id: string, name: string): DrawingTemplate | null;
}

export class DrawingTemplateNameConflictError extends Error {
	constructor() {
		super(
			'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
		);
	}
}

export class DrawingTemplateMutationError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

function templateFromRow(row: typeof drawingTemplates.$inferSelect): DrawingTemplate {
	const validated = validateCreateDrawingTemplateInput({
		type: row.type,
		name: row.name,
		style: JSON.parse(row.style) as unknown
	});
	if (!validated.ok) throw new Error('Invalid stored Drawing Template.');
	return {
		...validated.value,
		id: row.id,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		revision: row.revision
	};
}

export function createDrawingTemplateService({
	db,
	now = Date.now,
	generateId = randomUUID
}: {
	db: AppDb;
	now?: () => number;
	generateId?: () => string;
}): DrawingTemplateService {
	return {
		listByType(type) {
			return db
				.select()
				.from(drawingTemplates)
				.where(eq(drawingTemplates.type, type))
				.orderBy(asc(drawingTemplates.normalizedName), asc(drawingTemplates.id))
				.all()
				.map(templateFromRow);
		},
		rename(id, name) {
			try {
				const row = db
					.update(drawingTemplates)
					.set({
						name: name.trim(),
						normalizedName: name.trim().toLowerCase(),
						updatedAt: now(),
						revision: sql`${drawingTemplates.revision} + 1`
					})
					.where(eq(drawingTemplates.id, id))
					.returning()
					.get();
				return row ? templateFromRow(row) : null;
			} catch (error) {
				if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_UNIQUE')
					throw new DrawingTemplateNameConflictError();
				throw error;
			}
		},
		delete(id, revision) {
			const result = db
				.delete(drawingTemplates)
				.where(and(eq(drawingTemplates.id, id), eq(drawingTemplates.revision, revision)))
				.run();
			if (!result.changes) {
				const exists = db
					.select({ id: drawingTemplates.id })
					.from(drawingTemplates)
					.where(eq(drawingTemplates.id, id))
					.get();
				throw new DrawingTemplateMutationError(
					exists
						? 'Drawing Template changed. Refresh templates and retry.'
						: 'Drawing Template no longer exists. Refresh templates and retry.',
					exists ? 409 : 404
				);
			}
		},
		overwrite(id, revision, style) {
			const existing = db.select().from(drawingTemplates).where(eq(drawingTemplates.id, id)).get();
			if (!existing)
				throw new DrawingTemplateMutationError(
					'Drawing Template no longer exists. Refresh templates and retry.',
					404
				);
			const validated = validateCreateDrawingTemplateInput({
				type: existing.type,
				name: existing.name,
				style
			});
			if (!validated.ok) throw new DrawingTemplateMutationError(validated.error, 400);
			const updatedAt = now();
			const result = db
				.update(drawingTemplates)
				.set({ style: JSON.stringify(validated.value.style), updatedAt, revision: revision + 1 })
				.where(and(eq(drawingTemplates.id, id), eq(drawingTemplates.revision, revision)))
				.run();
			if (!result.changes)
				throw new DrawingTemplateMutationError(
					'Drawing Template changed. Refresh templates and retry.',
					409
				);
			return {
				...validated.value,
				id,
				createdAt: existing.createdAt,
				updatedAt,
				revision: revision + 1
			};
		},
		create(input) {
			const timestamp = now();
			const template: DrawingTemplate = {
				...input,
				name: input.name.trim(),
				id: generateId(),
				createdAt: timestamp,
				updatedAt: timestamp,
				revision: 1
			};
			try {
				db.insert(drawingTemplates)
					.values({
						...template,
						normalizedName: template.name.toLowerCase(),
						style: JSON.stringify(template.style)
					})
					.run();
			} catch (error) {
				if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_UNIQUE')
					throw new DrawingTemplateNameConflictError();
				throw error;
			}
			return template;
		}
	};
}
