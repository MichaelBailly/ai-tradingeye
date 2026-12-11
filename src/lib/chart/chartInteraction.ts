import type { Drawing, DrawingDraft, DrawingTool } from '#lib/types/drawings.ts';
import { createDrawingDraft, updateDrawingDraft } from '#lib/chart/drawings.ts';
import { DrawingInteractionBridge } from './drawingInteractionBridge';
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
	| { type: 'detach' }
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
	| { type: 'prevent-default' }
	| { type: 'capture-pointer' | 'release-pointer'; pointerId: number }
	| { type: 'select-drawing'; drawingId: string | null; deferred?: true }
	| { type: 'active-tool'; tool: DrawingTool }
	| { type: 'create-drawing'; draft: DrawingDraft }
	| { type: 'update-drawing'; drawingId: string; points: Drawing['points'] }
	| { type: 'delete-drawing' | 'open-settings'; drawingId: string };
export interface InteractionResult {
	cursor?: string;
	effects: InteractionEffect[];
}

/** DOM-independent gesture state. ChartController supplies navigation/projection operations. */
export class ChartInteraction {
	private readonly drawings: DrawingInteractionBridge;
	private draft: DrawingDraft | null = null;

	get draftDrawing(): DrawingDraft | null {
		return this.draft;
	}

	cancelPlacement(): boolean {
		if (!this.draft) return false;
		this.draft = null;
		this.controller.markDirty();
		return true;
	}

	private pointers = new Map<number, Point>();
	private primaryPointerId: number | null = null;
	private dragZone: ChartHitZone | null = null;
	private lastPinch: { distance: number; midX: number } | null = null;

	private pinchMetrics(): { distance: number; midX: number } | null {
		if (this.pointers.size !== 2) return null;
		const [a, b] = [...this.pointers.values()];
		return { distance: Math.hypot(b.x - a.x, b.y - a.y), midX: (a.x + b.x) / 2 };
	}

	constructor(
		private readonly controller: ChartController,
		private readonly defaultStyle: (type: Exclude<DrawingTool, 'pointer'>) => DrawingDraft['style']
	) {
		this.drawings = new DrawingInteractionBridge(controller);
	}

	private cursor(zone: ChartHitZone, point: Point, dragging = false): string {
		const drawingCursor = this.drawings.cursor(point.x, point.y, zone, !dragging);
		if (drawingCursor) return drawingCursor;
		if (zone === 'price-scale') return 'ns-resize';
		if (zone === 'time-scale') return 'ew-resize';
		if (zone === 'plot' || zone === 'rsi') return dragging ? 'grabbing' : 'crosshair';
		return 'default';
	}

	handle(command: InteractionCommand): InteractionResult {
		if (command.type === 'detach') {
			const effects: InteractionEffect[] = [...this.pointers.keys()].map((pointerId) => ({
				type: 'release-pointer',
				pointerId
			}));
			this.pointers.clear();
			this.primaryPointerId = null;
			this.dragZone = null;
			this.lastPinch = null;
			this.cancelPlacement();
			this.drawings.pointerEnd(true, effects);
			// Listener reattachment must preserve a stationary hover across Svelte updates.
			return { effects };
		}
		if (command.type === 'pointerleave') {
			this.controller.clearCrosshair();
			return { effects: [] };
		}
		if (command.type === 'keydown') {
			const effects: InteractionEffect[] = [];
			if (command.key === 'Escape' && this.cancelPlacement()) {
				this.primaryPointerId = null;
				this.dragZone = null;
				return { effects: [{ type: 'prevent-default' }] };
			}
			const drawingResult = this.drawings.keyDown(command.key, effects);
			if (drawingResult) {
				if (drawingResult === 'cancel-drag') this.primaryPointerId = null;
				effects.unshift({ type: 'prevent-default' });
				return { effects };
			}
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
			case 'dblclick': {
				const effects: InteractionEffect[] = [];
				if (this.drawings.doubleClick(command.x, command.y, zone, effects)) return { effects };
				if (zone === 'price-scale') this.controller.resetPriceScale();
				else if (zone === 'time-scale') this.controller.resetViewport();
				return { effects: [] };
			}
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
			case 'pointerdown': {
				if (command.pointerType === 'mouse' && command.button !== 0) return { effects: [] };
				this.pointers.set(command.pointerId, command);
				const effects: InteractionEffect[] = [
					{ type: 'capture-pointer', pointerId: command.pointerId }
				];
				const tool = this.controller.getActiveTool();
				if (this.pointers.size === 1 && zone === 'plot' && tool !== 'pointer') {
					const point = this.controller.pixelToDrawingPoint(command.x, command.y);
					if (point) {
						if (this.controller.setSelectedDrawingId(null))
							effects.push({ type: 'select-drawing', drawingId: null });
						this.draft = createDrawingDraft(tool, point, this.defaultStyle(tool));
						this.primaryPointerId = command.pointerId;
						this.dragZone = null;
						this.controller.markDirty();
						return { cursor: 'crosshair', effects };
					}
				}
				if (
					this.pointers.size === 1 &&
					this.drawings.pointerDown(command.x, command.y, zone, effects)
				) {
					this.primaryPointerId = command.pointerId;
					this.dragZone = null;
					this.lastPinch = null;
					return { cursor: this.cursor(zone, command), effects };
				}
				if (this.pointers.size === 1 && zone !== 'corner') {
					this.primaryPointerId = command.pointerId;
					this.dragZone = zone;
				}
				if (this.pointers.size === 2) {
					this.cancelPlacement();
					this.drawings.cancelForPinch();
					this.primaryPointerId = null;
					this.dragZone = null;
					this.lastPinch = this.pinchMetrics();
				}
				return this.pointers.size === 1
					? { cursor: this.cursor(zone, command, this.dragZone !== null), effects }
					: { effects };
			}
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
				if (this.draft && command.pointerId === this.primaryPointerId) {
					this.pointers.set(command.pointerId, command);
					const point = this.controller.pixelToDrawingPoint(command.x, command.y);
					if (point) {
						this.draft = updateDrawingDraft(this.draft, point);
						this.controller.markDirty();
					}
					return { effects: [] };
				}
				if (
					this.drawings.pointerMove(
						command.x,
						command.y,
						command.pointerId === this.primaryPointerId
					)
				) {
					if (this.pointers.has(command.pointerId)) this.pointers.set(command.pointerId, command);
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
				return this.pointers.size === 0 && command.pointerType === 'mouse'
					? { cursor: this.cursor(zone, command), effects: [] }
					: { effects: [] };
			}
			case 'pointerup':
			case 'pointercancel': {
				const effects: InteractionEffect[] = [
					{ type: 'release-pointer', pointerId: command.pointerId }
				];
				this.pointers.delete(command.pointerId);
				if (this.pointers.size < 2) this.lastPinch = null;
				if (command.pointerId === this.primaryPointerId || this.pointers.size === 0) {
					if (this.draft && command.pointerId === this.primaryPointerId) {
						const point =
							command.type === 'pointerup'
								? this.controller.pixelToDrawingPoint(command.x, command.y)
								: null;
						const committed = point ? updateDrawingDraft(this.draft, point) : null;
						this.cancelPlacement();
						if (committed) {
							this.controller.setActiveTool('pointer');
							effects.push(
								{ type: 'active-tool', tool: 'pointer' },
								{ type: 'create-drawing', draft: committed }
							);
						}
					}
					this.drawings.pointerEnd(command.type === 'pointercancel', effects);
					this.primaryPointerId = null;
					this.dragZone = null;
					return { cursor: this.cursor(zone, command), effects };
				}
				return { effects };
			}
		}
	}
}
