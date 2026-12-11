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
	| (Point & { type: 'pointerup' | 'pointercancel'; pointerId: number })
	| { type: 'pointerleave' }
	| { type: 'keydown'; key: string }
	| (Point & { type: 'dblclick' })
	| (Point & {
			type: 'wheel';
			deltaX: number;
			deltaY: number;
			deltaMode: number;
			ctrlKey: boolean;
	  });

export type InteractionEffect =
	{ type: 'prevent-default' } | { type: 'capture-pointer' | 'release-pointer'; pointerId: number };
export interface InteractionResult {
	cursor?: string;
	effects: InteractionEffect[];
}

/** DOM-independent gesture state. ChartController supplies navigation/projection operations. */
export class ChartInteraction {
	private pointers = new Map<number, Point>();
	private primaryPointerId: number | null = null;
	private dragZone: ChartHitZone | null = null;
	private lastPinch: { distance: number; midX: number } | null = null;

	private pinchMetrics(): { distance: number; midX: number } | null {
		if (this.pointers.size !== 2) return null;
		const [a, b] = [...this.pointers.values()];
		return { distance: Math.hypot(b.x - a.x, b.y - a.y), midX: (a.x + b.x) / 2 };
	}

	constructor(private readonly controller: ChartController) {}

	private cursor(zone: ChartHitZone, dragging = false): string {
		if (zone === 'price-scale') return 'ns-resize';
		if (zone === 'time-scale') return 'ew-resize';
		if (zone === 'plot' || zone === 'rsi') return dragging ? 'grabbing' : 'crosshair';
		return 'default';
	}

	handle(command: InteractionCommand): InteractionResult {
		if (command.type === 'pointerleave') {
			this.controller.clearCrosshair();
			return { effects: [] };
		}
		if (command.type === 'keydown') {
			const centerX = this.controller.getRenderState().layout.plotWidth / 2;
			switch (command.key) {
				case 'ArrowLeft':
					this.controller.panBySlots(-5);
					break;
				case 'ArrowRight':
					this.controller.panBySlots(5);
					break;
				case '+':
				case '=':
					this.controller.zoomSmoothAt(1.25, centerX);
					break;
				case '-':
				case '_':
					this.controller.zoomSmoothAt(0.8, centerX);
					break;
				case 'r':
				case 'R':
					this.controller.resetViewport();
					break;
				default:
					return { effects: [] };
			}
			return { effects: [{ type: 'prevent-default' }] };
		}
		const zone = hitTestZone(command.x, command.y, this.controller.getRenderState().layout);
		switch (command.type) {
			case 'dblclick':
				if (zone === 'price-scale') this.controller.resetPriceScale();
				else if (zone === 'time-scale') this.controller.resetViewport();
				return { effects: [] };
			case 'wheel': {
				const layout = this.controller.getRenderState().layout;
				if (layout.plotWidth > 0 && layout.plotHeight > 0) {
					const scale =
						command.deltaMode === 1
							? 16
							: command.deltaMode === 2
								? Math.max(layout.plotHeight, 100)
								: 1;
					const dx = command.deltaX * scale;
					const dy = command.deltaY * scale;
					if (zone === 'price-scale') {
						if (dy !== 0 && Math.abs(dy) >= Math.abs(dx))
							this.controller.scalePriceByFactor(Math.exp(dy * 0.0025));
					} else if (command.ctrlKey) {
						if (dy !== 0) this.controller.zoomSmoothAt(Math.exp(-dy * 0.01), command.x);
					} else if (Math.abs(dx) > 0 && Math.abs(dx) >= Math.abs(dy)) {
						this.controller.panByPixels(-dx);
					} else if (dy !== 0) this.controller.zoomSmoothAt(Math.exp(-dy * 0.0025), command.x);
				}
				return { effects: [{ type: 'prevent-default' }] };
			}
			case 'pointerdown':
				if (command.pointerType === 'mouse' && command.button !== 0) return { effects: [] };
				this.pointers.set(command.pointerId, command);
				if (this.pointers.size === 1 && zone !== 'corner') {
					this.primaryPointerId = command.pointerId;
					this.dragZone = zone;
				}
				if (this.pointers.size === 2) {
					this.primaryPointerId = null;
					this.dragZone = null;
					this.lastPinch = this.pinchMetrics();
				}
				return {
					cursor: this.cursor(zone, this.dragZone !== null),
					effects: [{ type: 'capture-pointer', pointerId: command.pointerId }]
				};
			case 'pointermove': {
				this.controller.setCrosshairPointer(command.x, command.y);
				if (this.pointers.size === 2 && this.pointers.has(command.pointerId)) {
					this.pointers.set(command.pointerId, command);
					const next = this.pinchMetrics();
					if (next && this.lastPinch && next.distance > 0 && this.lastPinch.distance > 0) {
						const factor = next.distance / this.lastPinch.distance;
						if (Math.abs(factor - 1) > 1e-4) this.controller.zoomAt(factor, next.midX);
						const dx = next.midX - this.lastPinch.midX;
						if (Math.abs(dx) > 0.01) this.controller.panByPixels(dx);
					}
					this.lastPinch = next;
					return { effects: [] };
				}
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
				if (this.pointers.size < 2) this.lastPinch = null;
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
