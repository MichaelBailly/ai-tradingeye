import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { drawings } from '#lib/server/db/schema.ts';
import {
	validateCreateDrawingInput,
	applyDrawingUpdate,
	type CreateDrawingInput,
	type Drawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { normalizeInstrumentParam } from '#lib/types/market.ts';

export interface DrawingServiceDeps {
	db: AppDb;
	now?: () => number;
	generateId?: () => string;
}

export interface DrawingService {
	listByInstrument(instrument: string): Drawing[];
	getById(id: string): Drawing | null;
	create(input: CreateDrawingInput): Drawing;
	update(id: string, input: UpdateDrawingInput): Drawing | null;
	delete(id: string): boolean;
}

function hydrateRow(row: typeof drawings.$inferSelect): Drawing | null {
	try {
		const parsedPoints: unknown = JSON.parse(row.points);
		const parsedStyle: unknown = JSON.parse(row.style);
		const validated = validateCreateDrawingInput({
			instrument: row.instrument,
			type: row.type,
			points: parsedPoints,
			style: parsedStyle
		});
		if (!validated.ok) return null;

		return {
			id: row.id,
			...validated.value,
			instrument: row.instrument,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		};
	} catch {
		return null;
	}
}

export function createDrawingService(deps: DrawingServiceDeps): DrawingService {
	const { db, now = () => Date.now(), generateId = () => randomUUID() } = deps;

	return {
		listByInstrument(rawInstrument: string): Drawing[] {
			const instrument = normalizeInstrumentParam(rawInstrument);
			const rows = db
				.select()
				.from(drawings)
				.where(eq(drawings.instrument, instrument))
				.orderBy(asc(drawings.createdAt), asc(drawings.id))
				.all();

			const result: Drawing[] = [];
			for (const row of rows) {
				const hydrated = hydrateRow(row);
				if (hydrated) result.push(hydrated);
			}
			return result;
		},

		getById(id: string): Drawing | null {
			const row = db.select().from(drawings).where(eq(drawings.id, id)).get();
			if (!row) return null;
			return hydrateRow(row);
		},

		create(input: CreateDrawingInput): Drawing {
			const timestamp = now();
			const id = generateId();
			const instrument = normalizeInstrumentParam(input.instrument);

			db.insert(drawings)
				.values({
					id,
					instrument,
					type: input.type,
					points: JSON.stringify(input.points),
					style: JSON.stringify(input.style),
					createdAt: timestamp,
					updatedAt: timestamp
				})
				.run();

			return {
				id,
				...input,
				instrument,
				createdAt: timestamp,
				updatedAt: timestamp
			};
		},

		update(id: string, input: UpdateDrawingInput): Drawing | null {
			const row = db.select().from(drawings).where(eq(drawings.id, id)).get();
			if (!row) return null;
			const existing = hydrateRow(row);
			if (!existing) return null;

			const updated = applyDrawingUpdate(existing, input);
			const updatedAt = now();

			db.update(drawings)
				.set({
					points: JSON.stringify(updated.points),
					style: JSON.stringify(updated.style),
					updatedAt
				})
				.where(eq(drawings.id, id))
				.run();

			return {
				...updated,
				updatedAt
			};
		},

		delete(id: string): boolean {
			const result = db.delete(drawings).where(eq(drawings.id, id)).run();
			return result.changes > 0;
		}
	};
}
