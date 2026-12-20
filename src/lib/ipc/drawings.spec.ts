import { describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type FibonacciRetracementDrawing,
	type RayDrawing,
	type RectangleDrawing
} from '#lib/types/drawings.ts';
import { buildUpdatedDrawing } from './drawingFixtures.ts';
import {
	createDrawingIpc,
	createIpcDrawingPersistence,
	deleteDrawingIpc,
	listDrawingsIpc,
	updateDrawingIpc
} from './drawings.ts';
import { DesktopIpcError } from './startup.ts';

const RECTANGLE: RectangleDrawing = {
	locked: false,
	id: 'rect-1',
	instrument: 'KRAKEN:BTC/USD',
	type: 'rectangle',
	points: [
		{ time: 1704067200, price: 42000 },
		{ time: 1704240000, price: 44500 }
	],
	style: { ...DEFAULT_RECTANGLE_STYLE },
	createdAt: 1704240000000,
	updatedAt: 1704240000000
};

const RAY: RayDrawing = {
	locked: false,
	id: 'ray-1',
	instrument: 'KRAKEN:BTC/USD',
	type: 'ray',
	points: [
		{ time: 1704067200, price: 41000 },
		{ time: 1704153600, price: 43000 }
	],
	style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' },
	createdAt: 1704240001000,
	updatedAt: 1704240001000
};

const FIBONACCI: FibonacciRetracementDrawing = {
	locked: false,
	id: 'fib-1',
	instrument: 'KRAKEN:BTC/USD',
	type: 'fibonacci_retracement',
	points: [
		{ time: 1704067200, price: 40000 },
		{ time: 1704326400, price: 48000 }
	],
	style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE },
	createdAt: 1704240002000,
	updatedAt: 1704240002000
};

describe('Desktop Drawings IPC adapter', () => {
	it('invokes list_drawings with explicit instrument and validates all drawing types', async () => {
		const response = {
			instrument: 'KRAKEN:BTC/USD',
			drawings: [RECTANGLE, RAY, FIBONACCI]
		};
		const invoke = vi.fn().mockResolvedValue(response);

		const result = await listDrawingsIpc('KRAKEN:BTC/USD', invoke);
		expect(invoke).toHaveBeenCalledWith('list_drawings', { instrument: 'KRAKEN:BTC/USD' });
		expect(result).toEqual(response);

		const persistence = createIpcDrawingPersistence(invoke);
		expect(await persistence.load('KRAKEN:BTC/USD')).toEqual([RECTANGLE, RAY, FIBONACCI]);
	});

	it('invokes create_drawing, update_drawing, and delete_drawing with named camelCase arguments', async () => {
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'create_drawing') return Promise.resolve(RECTANGLE);
			if (cmd === 'update_drawing')
				return Promise.resolve(
					buildUpdatedDrawing(
						RECTANGLE,
						{ style: { ...RECTANGLE.style, borderWidth: 3 } },
						1704240005000
					)
				);
			if (cmd === 'delete_drawing') return Promise.resolve(null);
			return Promise.reject(new Error(`Unexpected cmd: ${cmd}`));
		});

		const persistence = createIpcDrawingPersistence(invoke as never);

		const created = await persistence.create({
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: RECTANGLE.points,
			style: RECTANGLE.style
		});
		expect(invoke).toHaveBeenCalledWith('create_drawing', {
			input: {
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: RECTANGLE.points,
				style: RECTANGLE.style
			}
		});
		expect(created).toEqual(RECTANGLE);

		const updated = await persistence.update('rect-1', {
			style: { ...RECTANGLE.style, borderWidth: 3 }
		});
		expect(invoke).toHaveBeenCalledWith('update_drawing', {
			id: 'rect-1',
			input: { style: { ...RECTANGLE.style, borderWidth: 3 } }
		});
		expect(updated).toMatchObject({ id: 'rect-1', style: { borderWidth: 3 } });

		await expect(persistence.delete('rect-1')).resolves.toBeUndefined();
		expect(invoke).toHaveBeenCalledWith('delete_drawing', { id: 'rect-1' });
	});

	it('preserves canonical IpcError codes and does not retry uncertain mutations', async () => {
		const invoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'Local storage operation failed.'
		});

		await expect(
			createDrawingIpc(
				{
					locked: false,
					instrument: 'KRAKEN:BTC/USD',
					type: 'ray',
					points: RAY.points,
					style: RAY.style
				},
				invoke
			)
		).rejects.toMatchObject({
			name: 'DesktopIpcError',
			code: 'storage_failure',
			message: 'Local storage operation failed.'
		});
		expect(invoke).toHaveBeenCalledTimes(1);

		const notFoundInvoke = vi.fn().mockRejectedValue({
			code: 'not_found',
			message: 'Drawing not found.'
		});
		await expect(
			updateDrawingIpc('missing-id', { points: RAY.points }, notFoundInvoke)
		).rejects.toMatchObject({
			code: 'not_found',
			message: 'Drawing not found.'
		});
		expect(notFoundInvoke).toHaveBeenCalledTimes(1);

		const deleteFailInvoke = vi.fn().mockRejectedValue({
			code: 'storage_failure',
			message: 'Local storage operation failed.'
		});
		await expect(deleteDrawingIpc('ray-1', deleteFailInvoke)).rejects.toMatchObject({
			code: 'storage_failure'
		});
		expect(deleteFailInvoke).toHaveBeenCalledTimes(1);
	});

	it('rejects malformed payloads with internal DesktopIpcError', async () => {
		const badList = vi.fn().mockResolvedValue({ instrument: 'KRAKEN:BTC/USD', drawings: [{}] });
		await expect(listDrawingsIpc('KRAKEN:BTC/USD', badList)).rejects.toBeInstanceOf(
			DesktopIpcError
		);

		const badDelete = vi.fn().mockResolvedValue({ unexpected: true });
		await expect(deleteDrawingIpc('rect-1', badDelete)).rejects.toBeInstanceOf(DesktopIpcError);
	});
});
