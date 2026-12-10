import type { Drawing, DrawingTool, DrawingDraft } from '#lib/types/drawings.ts';
import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';
import type { ChartController } from './controller';
import { getHandleCursor, type DrawingHandleId } from './drawings';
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

export interface ChartInteractionOptions {
	keyboardTarget?: Window | HTMLElement | null;
	onCreateDrawing?: (draft: DrawingDraft) => void;
	onActiveToolChange?: (tool: DrawingTool) => void;
	onSelectedDrawingChange?: (drawingId: string | null) => void;
	onUpdateDrawingPoints?: (drawingId: string, points: Drawing['points']) => void;
	onDeleteDrawing?: (drawingId: string) => void;
	onOpenSettings?: (drawingId: string) => void;
}

interface PointerPoint {
	x: number;
	y: number;
}

const WHEEL_ZOOM_SENSITIVITY = 0.0025;
const PINCH_ZOOM_SENSITIVITY = 0.01;
const KEYBOARD_PAN_SLOTS = 5;
const KEYBOARD_ZOOM_IN_FACTOR = 1.25;
const KEYBOARD_ZOOM_OUT_FACTOR = 0.8;

function getPinchMetrics(pointers: Map<number, PointerPoint>): {
	distance: number;
	midX: number;
} | null {
	if (pointers.size !== 2) return null;
	const iterator = pointers.values();
	const a = iterator.next().value;
	const b = iterator.next().value;
	if (!a || !b) return null;
	return {
		distance: Math.hypot(b.x - a.x, b.y - a.y),
		midX: (a.x + b.x) / 2
	};
}

export function attachChartInteractions(
	canvas: HTMLCanvasElement,
	controller: ChartController,
	options: ChartInteractionOptions = {}
): () => void {
	const keyboardTarget =
		options.keyboardTarget !== undefined
			? options.keyboardTarget
			: typeof window !== 'undefined'
				? window
				: null;

	const activePointers = new Map<number, PointerPoint>();
	let dragZone: ChartHitZone | null = null;
	let drawingDragMode: 'move' | 'resize' | null = null;
	let activeResizeHandle: DrawingHandleId | null = null;
	let primaryPointerId: number | null = null;
	let lastPinch: { distance: number; midX: number } | null = null;

	const selectDrawing = (drawingId: string | null): void => {
		if (controller.setSelectedDrawingId(drawingId)) {
			options.onSelectedDrawingChange?.(controller.getSelectedDrawingId());
		}
	};

	const getLocalCoords = (clientX: number, clientY: number): PointerPoint => {
		const rect = canvas.getBoundingClientRect();
		return {
			x: clientX - rect.left,
			y: clientY - rect.top
		};
	};

	const updateCursor = (zone: ChartHitZone, dragging: boolean, point?: PointerPoint): void => {
		if (drawingDragMode === 'resize' && activeResizeHandle) {
			canvas.style.cursor = getHandleCursor(activeResizeHandle);
			return;
		}
		if (drawingDragMode === 'move') {
			canvas.style.cursor = 'grabbing';
			return;
		}
		if (zone === 'price-scale') {
			canvas.style.cursor = 'ns-resize';
		} else if (zone === 'time-scale') {
			canvas.style.cursor = 'ew-resize';
		} else if (zone === 'plot' || zone === 'rsi') {
			if (dragging) {
				canvas.style.cursor = 'grabbing';
			} else if (zone === 'plot' && point && controller.getActiveTool() === 'pointer') {
				const hit = controller.hitTestDrawing(point.x, point.y);
				if (hit?.kind === 'handle') {
					canvas.style.cursor = getHandleCursor(hit.handle);
				} else if (hit?.kind === 'border' || hit?.kind === 'interior') {
					canvas.style.cursor = 'move';
				} else {
					canvas.style.cursor = 'crosshair';
				}
			} else {
				canvas.style.cursor = 'crosshair';
			}
		} else {
			canvas.style.cursor = 'default';
		}
	};

	const onWheel = (event: WheelEvent): void => {
		event.preventDefault();

		const layout = controller.getRenderState().layout;
		if (layout.plotWidth <= 0 || layout.plotHeight <= 0) return;

		const { x, y } = getLocalCoords(event.clientX, event.clientY);
		const zone = hitTestZone(x, y, layout);
		const lineScale =
			event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(layout.plotHeight, 100) : 1;
		const deltaX = event.deltaX * lineScale;
		const deltaY = event.deltaY * lineScale;

		if (zone === 'price-scale') {
			if (deltaY !== 0 && Math.abs(deltaY) >= Math.abs(deltaX)) {
				const factor = Math.exp(deltaY * WHEEL_ZOOM_SENSITIVITY);
				controller.scalePriceByFactor(factor);
			}
			return;
		}

		if (event.ctrlKey) {
			if (deltaY !== 0) {
				const factor = Math.exp(-deltaY * PINCH_ZOOM_SENSITIVITY);
				controller.zoomSmoothAt(factor, x);
			}
			return;
		}

		if (Math.abs(deltaX) > 0 && Math.abs(deltaX) >= Math.abs(deltaY)) {
			controller.panByPixels(-deltaX);
			return;
		}

		if (deltaY !== 0) {
			const factor = Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY);
			controller.zoomSmoothAt(factor, x);
		}
	};

	const onPointerDown = (event: PointerEvent): void => {
		if (event.pointerType === 'mouse' && event.button !== 0) return;

		const point = getLocalCoords(event.clientX, event.clientY);
		activePointers.set(event.pointerId, point);

		try {
			canvas.setPointerCapture(event.pointerId);
		} catch {
			// Ignore synthetic pointer events that cannot be captured
		}

		if (activePointers.size === 1) {
			const layout = controller.getRenderState().layout;
			const zone = hitTestZone(point.x, point.y, layout);

			if (zone === 'plot' && controller.getActiveTool() !== 'pointer') {
				selectDrawing(null);
				if (!controller.hasDraftDrawing()) {
					controller.startDrawingPlacement(point.x, point.y);
				} else {
					const created = controller.commitDrawingPlacement(point.x, point.y);
					if (created) {
						options.onActiveToolChange?.('pointer');
						options.onCreateDrawing?.(created);
					}
				}
				dragZone = null;
				drawingDragMode = null;
				activeResizeHandle = null;
				primaryPointerId = null;
				lastPinch = null;
				updateCursor(zone, false, point);
				return;
			}

			if (zone === 'plot') {
				const hit = controller.hitTestDrawing(point.x, point.y);
				if (hit?.kind === 'handle') {
					controller.startDrawingResize(hit.drawingId, hit.handle);
					dragZone = null;
					drawingDragMode = 'resize';
					activeResizeHandle = hit.handle;
					primaryPointerId = event.pointerId;
					lastPinch = null;
					updateCursor(zone, true, point);
					return;
				}
				if (hit?.kind === 'border' || hit?.kind === 'interior') {
					selectDrawing(hit.drawingId);
					controller.startDrawingMove(hit.drawingId, point.x, point.y);
					dragZone = null;
					drawingDragMode = 'move';
					activeResizeHandle = null;
					primaryPointerId = event.pointerId;
					lastPinch = null;
					updateCursor(zone, true, point);
					return;
				}
				// Clicked empty chart space (or unselected Rectangle interior) -> deselect and pan normally
				selectDrawing(null);
			}

			if (zone !== 'corner') {
				dragZone = zone;
				drawingDragMode = null;
				activeResizeHandle = null;
				primaryPointerId = event.pointerId;
				updateCursor(zone, true, point);
			}
			lastPinch = null;
		} else if (activePointers.size === 2) {
			if (drawingDragMode) {
				controller.cancelDrawingDrag();
				drawingDragMode = null;
				activeResizeHandle = null;
			}
			dragZone = null;
			primaryPointerId = null;
			lastPinch = getPinchMetrics(activePointers);
		}
	};

	const onPointerMove = (event: PointerEvent): void => {
		const point = getLocalCoords(event.clientX, event.clientY);

		if (activePointers.size === 2 && activePointers.has(event.pointerId)) {
			activePointers.set(event.pointerId, point);
			const nextPinch = getPinchMetrics(activePointers);
			if (nextPinch && lastPinch && lastPinch.distance > 0 && nextPinch.distance > 0) {
				const scaleFactor = nextPinch.distance / lastPinch.distance;
				if (Math.abs(scaleFactor - 1) > 1e-4) {
					controller.zoomAt(scaleFactor, nextPinch.midX);
				}
				const panDelta = nextPinch.midX - lastPinch.midX;
				if (Math.abs(panDelta) > 0.01) {
					controller.panByPixels(panDelta);
				}
			}
			lastPinch = nextPinch;
			return;
		}

		if (controller.hasDraftDrawing()) {
			controller.updateDrawingPlacement(point.x, point.y);
			return;
		}

		if (drawingDragMode && event.pointerId === primaryPointerId) {
			activePointers.set(event.pointerId, point);
			controller.updateDrawingDrag(point.x, point.y);
			return;
		}

		if (dragZone && event.pointerId === primaryPointerId) {
			const prev = activePointers.get(event.pointerId);
			activePointers.set(event.pointerId, point);
			if (!prev) return;

			const dx = point.x - prev.x;
			const dy = point.y - prev.y;

			if (dragZone === 'plot') {
				controller.panByPixels(dx, dy);
			} else if (dragZone === 'rsi') {
				controller.panByPixels(dx);
			} else if (dragZone === 'price-scale') {
				controller.scalePriceByDrag(dy);
			} else if (dragZone === 'time-scale') {
				controller.zoomTimeScaleByDrag(dx);
			}
			return;
		}

		if (activePointers.size === 0 && event.pointerType === 'mouse') {
			const layout = controller.getRenderState().layout;
			updateCursor(hitTestZone(point.x, point.y, layout), false, point);
		}
	};

	const onPointerUpOrCancel = (event: PointerEvent): void => {
		activePointers.delete(event.pointerId);

		try {
			if (canvas.hasPointerCapture?.(event.pointerId)) {
				canvas.releasePointerCapture(event.pointerId);
			}
		} catch {
			// Ignore synthetic pointer events
		}

		if (activePointers.size < 2) {
			lastPinch = null;
		}

		if (event.pointerId === primaryPointerId || activePointers.size === 0) {
			if (drawingDragMode) {
				if (event.type === 'pointercancel') {
					controller.cancelDrawingDrag();
				} else {
					const committed = controller.commitDrawingDrag();
					if (committed) {
						options.onUpdateDrawingPoints?.(committed.id, committed.points);
					}
				}
				drawingDragMode = null;
				activeResizeHandle = null;
			}
			dragZone = null;
			primaryPointerId = null;
			const point = getLocalCoords(event.clientX, event.clientY);
			const layout = controller.getRenderState().layout;
			updateCursor(hitTestZone(point.x, point.y, layout), false, point);
		}
	};

	const onDoubleClick = (event: MouseEvent): void => {
		const point = getLocalCoords(event.clientX, event.clientY);
		const layout = controller.getRenderState().layout;
		const zone = hitTestZone(point.x, point.y, layout);

		if (zone === 'plot' && controller.getActiveTool() === 'pointer') {
			const hit = controller.hitTestDrawing(point.x, point.y, { includeUnselectedInterior: true });
			if (hit) {
				selectDrawing(hit.drawingId);
				options.onOpenSettings?.(hit.drawingId);
				return;
			}
		}

		if (zone === 'price-scale') {
			controller.resetPriceScale();
		} else if (zone === 'time-scale') {
			controller.resetViewport();
		}
	};

	const onKeyDown = (event: Event): void => {
		if (!(event instanceof KeyboardEvent)) return;
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		if (shouldSuppressChartShortcuts(event.target)) return;

		const layout = controller.getRenderState().layout;
		const centerX = layout.plotWidth / 2;

		switch (event.key) {
			case 'Escape':
				if (controller.cancelDrawingPlacement()) {
					event.preventDefault();
				} else if (controller.cancelDrawingDrag()) {
					drawingDragMode = null;
					activeResizeHandle = null;
					primaryPointerId = null;
					event.preventDefault();
				} else if (controller.getSelectedDrawingId() !== null) {
					selectDrawing(null);
					event.preventDefault();
				}
				break;
			case 'Delete':
			case 'Backspace': {
				const selectedId = controller.getSelectedDrawingId();
				if (selectedId !== null) {
					event.preventDefault();
					options.onDeleteDrawing?.(selectedId);
					selectDrawing(null);
				}
				break;
			}
			case 'ArrowLeft':
				event.preventDefault();
				controller.panBySlots(-KEYBOARD_PAN_SLOTS);
				break;
			case 'ArrowRight':
				event.preventDefault();
				controller.panBySlots(KEYBOARD_PAN_SLOTS);
				break;
			case '+':
			case '=':
				event.preventDefault();
				controller.zoomSmoothAt(KEYBOARD_ZOOM_IN_FACTOR, centerX);
				break;
			case '-':
			case '_':
				event.preventDefault();
				controller.zoomSmoothAt(KEYBOARD_ZOOM_OUT_FACTOR, centerX);
				break;
			case 'r':
			case 'R':
				event.preventDefault();
				controller.resetViewport();
				break;
		}
	};

	canvas.addEventListener('wheel', onWheel, { passive: false });
	canvas.addEventListener('pointerdown', onPointerDown);
	canvas.addEventListener('pointermove', onPointerMove);
	canvas.addEventListener('pointerup', onPointerUpOrCancel);
	canvas.addEventListener('pointercancel', onPointerUpOrCancel);
	canvas.addEventListener('dblclick', onDoubleClick);
	keyboardTarget?.addEventListener('keydown', onKeyDown);

	return () => {
		canvas.removeEventListener('wheel', onWheel);
		canvas.removeEventListener('pointerdown', onPointerDown);
		canvas.removeEventListener('pointermove', onPointerMove);
		canvas.removeEventListener('pointerup', onPointerUpOrCancel);
		canvas.removeEventListener('pointercancel', onPointerUpOrCancel);
		canvas.removeEventListener('dblclick', onDoubleClick);
		keyboardTarget?.removeEventListener('keydown', onKeyDown);
	};
}
