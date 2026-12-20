import type { DesktopCommands } from '#lib/ipc/types.ts';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
	applyDrawingUpdate,
	validateCreateDrawingInput,
	validateUpdateDrawingInput,
	type Drawing,
	type ValidationResult
} from '#lib/types/drawings.ts';
import {
	validateCreateDrawingTemplateInput,
	validateDrawingTemplateName,
	isDrawingType
} from '#lib/types/drawingTemplates.ts';
import { isValidInstrumentId } from '#lib/types/market.ts';
import { DesktopIpcError } from '#lib/ipc/client.ts';
import { transaction } from './database.ts';

function checked<T>(result: ValidationResult<T>) {
	if (!result.ok) throw new DesktopIpcError('invalid_input', result.error);
	return result.value;
}
type Row = Record<string, SQLOutputValue>;
function drawing(row: Row): Drawing {
	const input = checked(
		validateCreateDrawingInput({
			instrument: row.instrument,
			type: row.type,
			locked: row.locked === 1,
			points: JSON.parse(String(row.points)) as unknown,
			style: JSON.parse(String(row.style)) as unknown
		})
	);
	return {
		...input,
		locked: row.locked === 1,
		id: String(row.id),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at)
	};
}
function template(row: Row) {
	const input = checked(
		validateCreateDrawingTemplateInput({
			name: row.name,
			type: row.type,
			style: JSON.parse(String(row.style)) as unknown
		})
	);
	return {
		...input,
		id: String(row.id),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
		revision: Number(row.revision)
	};
}
function required(row: Row | undefined) {
	if (!row) throw new DesktopIpcError('not_found', 'Item no longer exists.');
	return row;
}
function execute<T>(db: DatabaseSync, operation: () => T): T {
	try {
		return transaction(db, operation);
	} catch (error) {
		if (
			error instanceof Error &&
			error.message.includes('UNIQUE constraint failed: drawing_templates.type')
		)
			throw new DesktopIpcError(
				'template_name_conflict',
				'A template with this name already exists.'
			);
		throw error;
	}
}

export function createDrawings(db: DatabaseSync) {
	return {
		listDrawings: (args: DesktopCommands['list_drawings']['args']) =>
			execute(db, () => {
				const invalid = new DesktopIpcError('invalid_input', 'Invalid drawing request.');

				const { instrument } = args;
				if (typeof instrument !== 'string' || !isValidInstrumentId(instrument)) throw invalid;
				return {
					instrument,
					drawings: db
						.prepare('SELECT * FROM drawings WHERE instrument=? ORDER BY created_at,id')
						.all(instrument)
						.map(drawing)
				};
			}),
		createDrawing: (args: DesktopCommands['create_drawing']['args']) =>
			execute(db, () => {
				const now = Date.now();

				const input = checked(validateCreateDrawingInput(args.input));
				const key = crypto.randomUUID();
				db.prepare('INSERT INTO drawings VALUES(?,?,?,?,?,?,?,?)').run(
					key,
					input.instrument,
					input.type,
					JSON.stringify(input.points),
					JSON.stringify(input.style),
					now,
					now,
					Number(input.locked ?? false)
				);
				return {
					...input,
					locked: input.locked ?? false,
					id: key,
					createdAt: now,
					updatedAt: now
				};
			}),
		updateDrawing: (args: DesktopCommands['update_drawing']['args']) =>
			execute(db, () => {
				const now = Date.now();
				const { id } = args;

				const existing = drawing(required(db.prepare('SELECT * FROM drawings WHERE id=?').get(id)));
				const next = applyDrawingUpdate(
					existing,
					checked(validateUpdateDrawingInput(args.input, existing))
				);
				db.prepare('UPDATE drawings SET points=?,style=?,updated_at=?,locked=? WHERE id=?').run(
					JSON.stringify(next.points),
					JSON.stringify(next.style),
					now,
					Number(next.locked),
					id
				);
				return { ...next, updatedAt: now };
			}),
		deleteDrawing: (args: DesktopCommands['delete_drawing']['args']) =>
			execute(db, () => {
				const { id } = args;
				required(db.prepare('DELETE FROM drawings WHERE id=? RETURNING id').get(id));
				return null;
			}),
		listTemplates: (args: DesktopCommands['list_drawing_templates']['args']) =>
			execute(db, () => {
				const invalid = new DesktopIpcError('invalid_input', 'Invalid drawing request.');

				if (!isDrawingType(args.type)) throw invalid;
				return {
					type: args.type,
					templates: db
						.prepare('SELECT * FROM drawing_templates WHERE type=? ORDER BY normalized_name,id')
						.all(args.type)
						.map(template)
				};
			}),
		createTemplate: (args: DesktopCommands['create_drawing_template']['args']) =>
			execute(db, () => {
				const now = Date.now();

				const { type, name, style } = checked(validateCreateDrawingTemplateInput(args.input));
				return template(
					required(
						db
							.prepare('INSERT INTO drawing_templates VALUES(?,?,?,?,?,?,?,1) RETURNING *')
							.get(
								crypto.randomUUID(),
								type,
								name,
								name.toLowerCase(),
								JSON.stringify(style),
								now,
								now
							)
					)
				);
			}),
		renameTemplate: (args: DesktopCommands['rename_drawing_template']['args']) =>
			execute(db, () => {
				const now = Date.now();
				const { id } = args;

				const name = checked(validateDrawingTemplateName(args.name));
				return template(
					required(
						db
							.prepare(
								'UPDATE drawing_templates SET name=?,normalized_name=?,updated_at=?,revision=revision+1 WHERE id=? RETURNING *'
							)
							.get(name, name.toLowerCase(), now, id)
					)
				);
			}),
		overwriteTemplate: (args: DesktopCommands['overwrite_drawing_template']['args']) =>
			execute(db, () => {
				const now = Date.now();
				const { id } = args;

				const current = template(
					required(db.prepare('SELECT * FROM drawing_templates WHERE id=?').get(id))
				);
				if (args.revision !== current.revision)
					throw new DesktopIpcError(
						'template_revision_conflict',
						'Template has changed. Refresh and retry.'
					);

				const { style } = checked(
					validateCreateDrawingTemplateInput({
						type: current.type,
						name: current.name,
						style: args.style
					})
				);
				return template(
					required(
						db
							.prepare(
								'UPDATE drawing_templates SET style=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=? RETURNING *'
							)
							.get(JSON.stringify(style), now, id, current.revision)
					)
				);
			}),
		deleteTemplate: (args: DesktopCommands['delete_drawing_template']['args']) =>
			execute(db, () => {
				const { id } = args;

				const current = template(
					required(db.prepare('SELECT * FROM drawing_templates WHERE id=?').get(id))
				);
				if (args.revision !== current.revision)
					throw new DesktopIpcError(
						'template_revision_conflict',
						'Template has changed. Refresh and retry.'
					);
				db.prepare('DELETE FROM drawing_templates WHERE id=? AND revision=?').run(
					id,
					current.revision
				);
				return null;
			})
	};
}
