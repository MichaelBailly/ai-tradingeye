import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { AppDb } from '#lib/server/db/factory.ts';
import { drawings } from '#lib/server/db/schema.ts';
import {
	validateRectanglePoints,
	validateRectangleStyle,
	type CreateDrawingInput,
	type Drawing,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import { normalizePairParam } from '#lib/types/market.ts';

export interface DrawingServiceDeps {
	db: AppDb;
	now?: () => number;
	generateId?: () => string;
}

export interface DrawingService {
	listByPair(pair: string): Drawing[];
	getById(id: string): Drawing | null;
	create(input: CreateDrawingInput): Drawing;
	update(id: string, input: UpdateDrawingInput): Drawing | null;
	delete(id: string): boolean;
}

function hydrateRow(row: typeof drawings.$inferSelect): Drawing | null {
	if (row.type !== 'rectangle') return null;

	try {
		const parsedPoints: unknown = JSON.parse(row.points);
		const parsedStyle: unknown = JSON.parse(row.style);
		const points = validateRectanglePoints(parsedPoints);
		const style = validateRectangleStyle(parsedStyle);
		if (!points.ok || !style.ok) return null;

		return {
			id: row.id,
			pair: row.pair,
			type: 'rectangle',
			points: points.value,
			style: style.value,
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
		listByPair(rawPair: string): Drawing[] {
			const pair = normalizePairParam(rawPair);
			const rows = db
				.select()
				.from(drawings)
				.where(eq(drawings.pair, pair))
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
			const pair = normalizePairParam(input.pair);

			db.insert(drawings)
				.values({
					id,
					pair,
					type: input.type,
					points: JSON.stringify(input.points),
					style: JSON.stringify(input.style),
					createdAt: timestamp,
					updatedAt: timestamp
				})
				.run();

			return {
				id,
				pair,
				type: input.type,
				points: input.points,
				style: input.style,
				createdAt: timestamp,
				updatedAt: timestamp
			};
		},

		update(id: string, input: UpdateDrawingInput): Drawing | null {
			const row = db.select().from(drawings).where(eq(drawings.id, id)).get();
			if (!row) return null;
			const existing = hydrateRow(row);
			if (!existing) return null;

			const nextPoints = input.points ?? existing.points;
			const nextStyle = input.style ?? existing.style;
			const updatedAt = now();

			db.update(drawings)
				.set({
					points: JSON.stringify(nextPoints),
					style: JSON.stringify(nextStyle),
					updatedAt
				})
				.where(eq(drawings.id, id))
				.run();

			return {
				...existing,
				points: nextPoints,
				style: nextStyle,
				updatedAt
			};
		},

		delete(id: string): boolean {
			const result = db.delete(drawings).where(eq(drawings.id, id)).run();
			return result.changes > 0;
		}
	};
}
