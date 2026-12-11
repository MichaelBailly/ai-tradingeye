import type { ChartController } from './controller';
import type { ChartLayout } from './types';

export type ChartHitZone = 'plot' | 'rsi' | 'price-scale' | 'time-scale' | 'corner';

export function hitTestZone(x: number, y: number, layout: ChartLayout): ChartHitZone {
	const inPlotX = x >= 0 && x < layout.plotWidth;
	const inPlotY = y >= 0 && y < layout.plotHeight;
	if (inPlotX && inPlotY) return 'plot';
	if (x >= layout.plotWidth && inPlotY) return 'price-scale';
	if (inPlotX && y >= layout.plotHeight && y < layout.plotHeight + (layout.rsiHeight ?? 0))
		return 'rsi';
	if (inPlotX && y >= layout.plotHeight + (layout.rsiHeight ?? 0)) return 'time-scale';
	return 'corner';
}

interface Point {
	x: number;
	y: number;
}
export type InteractionCommand =
	| (Point & { type: 'pointerdown'; pointerId: number; pointerType: string; button: number })
	| (Point & { type: 'pointermove'; pointerId: number; pointerType: string })
	| (Point & { type: 'pointerup' | 'pointercancel'; pointerId: number });

export type InteractionEffect = { type: 'capture-pointer' | 'release-pointer'; pointerId: number };
export interface InteractionResult {
	cursor?: string;
	effects: InteractionEffect[];
}

/** DOM-independent gesture state. ChartController supplies navigation/projection operations. */
export class ChartInteraction {
	private pointers = new Map<number, Point>();
	private primaryPointerId: number | null = null;
	private dragZone: ChartHitZone | null = null;

	constructor(private readonly controller: ChartController) {}

	private cursor(zone: ChartHitZone, dragging = false): string {
		if (zone === 'price-scale') return 'ns-resize';
		if (zone === 'time-scale') return 'ew-resize';
		if (zone === 'plot' || zone === 'rsi') return dragging ? 'grabbing' : 'crosshair';
		return 'default';
	}

	handle(command: InteractionCommand): InteractionResult {
		const zone = hitTestZone(command.x, command.y, this.controller.getRenderState().layout);
		switch (command.type) {
			case 'pointerdown':
				if (command.pointerType === 'mouse' && command.button !== 0) return { effects: [] };
				this.pointers.set(command.pointerId, command);
				if (this.pointers.size === 1 && zone !== 'corner') {
					this.primaryPointerId = command.pointerId;
					this.dragZone = zone;
				}
				return {
					cursor: this.cursor(zone, this.dragZone !== null),
					effects: [{ type: 'capture-pointer', pointerId: command.pointerId }]
				};
			case 'pointermove': {
				if (this.dragZone && command.pointerId === this.primaryPointerId) {
					const previous = this.pointers.get(command.pointerId);
					this.pointers.set(command.pointerId, command);
					if (previous) {
						const dx = command.x - previous.x;
						const dy = command.y - previous.y;
						if (this.dragZone === 'plot') this.controller.panByPixels(dx, dy);
						else if (this.dragZone === 'rsi') this.controller.panByPixels(dx);
						else if (this.dragZone === 'price-scale') this.controller.scalePriceByDrag(dy);
						else if (this.dragZone === 'time-scale') this.controller.zoomTimeScaleByDrag(dx);
					}
					return { effects: [] };
				}
				return { cursor: this.cursor(zone), effects: [] };
			}
			case 'pointerup':
			case 'pointercancel':
				this.pointers.delete(command.pointerId);
				if (command.pointerId === this.primaryPointerId || this.pointers.size === 0) {
					this.primaryPointerId = null;
					this.dragZone = null;
				}
				return {
					cursor: this.cursor(zone),
					effects: [{ type: 'release-pointer', pointerId: command.pointerId }]
				};
		}
	}
}
