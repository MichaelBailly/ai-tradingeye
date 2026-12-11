import type { ChartController } from './controller';
import type { ChartHitZone, InteractionEffect } from './chartInteraction';
import { getHandleCursor, type DrawingHandleId } from './drawings';

/**
 * Transitional bridge for #76, removed by the Drawing migrations (#77/#78).
 * Drawing geometry/draft/drag data stays in ChartController. This bridge only
 * translates gestures into the legacy Drawing calls and outward effects.
 * It owns no pointers, primary pointer, navigation drag zone, or pinch metrics.
 */
export class DrawingInteractionBridge {
	private drag: { kind: 'move' } | { kind: 'resize'; handle: DrawingHandleId } | null = null;

	constructor(private readonly controller: ChartController) {}

	private select(drawingId: string | null, effects: InteractionEffect[]): void {
		if (this.controller.setSelectedDrawingId(drawingId)) {
			effects.push({ type: 'select-drawing', drawingId: this.controller.getSelectedDrawingId() });
		}
	}

	pointerDown(x: number, y: number, zone: ChartHitZone, effects: InteractionEffect[]): boolean {
		this.drag = null;
		if (zone !== 'plot') return false;
		if (this.controller.getActiveTool() !== 'pointer') {
			this.select(null, effects);
			if (!this.controller.hasDraftDrawing()) this.controller.startDrawingPlacement(x, y);
			else {
				const draft = this.controller.commitDrawingPlacement(x, y);
				if (draft)
					effects.push({ type: 'active-tool', tool: 'pointer' }, { type: 'create-drawing', draft });
			}
			return true;
		}
		const hit = this.controller.hitTestDrawing(x, y);
		if (hit?.kind === 'handle') {
			this.controller.startDrawingResize(hit.drawingId, hit.handle);
			this.drag = { kind: 'resize', handle: hit.handle };
			return true;
		}
		if (hit?.kind === 'border' || hit?.kind === 'interior') {
			this.select(hit.drawingId, effects);
			this.controller.startDrawingMove(hit.drawingId, x, y);
			this.drag = { kind: 'move' };
			return true;
		}
		this.select(null, effects);
		return false;
	}

	pointerMove(x: number, y: number, isPrimary: boolean): boolean {
		if (this.controller.hasDraftDrawing()) {
			this.controller.updateDrawingPlacement(x, y);
			return true;
		}
		if (this.drag && isPrimary) {
			this.controller.updateDrawingDrag(x, y);
			return true;
		}
		return false;
	}

	pointerEnd(cancelled: boolean, effects: InteractionEffect[]): void {
		if (this.drag) {
			if (cancelled) this.controller.cancelDrawingDrag();
			else {
				const committed = this.controller.commitDrawingDrag();
				if (committed)
					effects.push({
						type: 'update-drawing',
						drawingId: committed.id,
						points: committed.points
					});
			}
		}
		this.drag = null;
	}

	cancelForPinch(): void {
		this.controller.cancelDrawingDrag();
		this.controller.cancelDrawingPlacement();
		this.drag = null;
	}

	keyDown(key: string, effects: InteractionEffect[]): 'handled' | 'cancel-drag' | null {
		if (key === 'Escape') {
			if (this.controller.cancelDrawingPlacement()) return 'handled';
			if (this.controller.cancelDrawingDrag()) {
				this.drag = null;
				return 'cancel-drag';
			}
			if (this.controller.getSelectedDrawingId() !== null) {
				this.select(null, effects);
				return 'handled';
			}
		} else if (key === 'Delete' || key === 'Backspace') {
			const drawingId = this.controller.getSelectedDrawingId();
			if (drawingId !== null) {
				// Deletion must discard pending edits before deselection can notify
				// the editing session (which flushes unsent style on selection change).
				// Keep this legacy ordering until #77/#78 migrate Drawing effects.
				effects.push(
					{ type: 'delete-drawing', drawingId },
					{ type: 'select-drawing', drawingId: null, deferred: true }
				);
				return 'handled';
			}
		}
		return null;
	}

	doubleClick(x: number, y: number, zone: ChartHitZone, effects: InteractionEffect[]): boolean {
		if (zone !== 'plot' || this.controller.getActiveTool() !== 'pointer') return false;
		const hit = this.controller.hitTestDrawing(x, y, { includeUnselectedInterior: true });
		if (!hit) return false;
		this.select(hit.drawingId, effects);
		effects.push({ type: 'open-settings', drawingId: hit.drawingId });
		return true;
	}

	cursor(x: number, y: number, zone: ChartHitZone, hover: boolean): string | null {
		if (this.drag?.kind === 'resize') return getHandleCursor(this.drag.handle);
		if (this.drag?.kind === 'move') return 'grabbing';
		if (hover && zone === 'plot' && this.controller.getActiveTool() === 'pointer') {
			const hit = this.controller.hitTestDrawing(x, y);
			if (hit?.kind === 'handle') return getHandleCursor(hit.handle);
			if (hit?.kind === 'border' || hit?.kind === 'interior') return 'move';
		}
		return null;
	}
}
