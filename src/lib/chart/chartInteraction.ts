import {
	DEFAULT_MAGNET_MODE,
	resolveMagnetTarget,
	type MagnetMode,
	type MagnetTarget
} from '#lib/chart/magnet.ts';
import { validateRayPoints } from '#lib/types/drawings.ts';
import {
	applyDrawingUpdate,
	type Drawing,
	type DrawingDraft,
	type DrawingTool,
	type DrawingPoint,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import {
	createDrawingDraft,
	updateDrawingDraft,
	getHandleCursor,
	moveDrawingPoints,
	resizeDrawingPoints,
	hitTestDrawings,
	indexToTimestamp,
	MIN_DRAWING_PRICE,
	resolveDrawingGeometry,
	timestampToIndex,
	type DrawingHitResult,
	type DrawingProjectionContext,
	type HitTestDrawingsOptions,
	type DrawingGeometry,
	type DrawingHandleId
} from '#lib/chart/drawings.ts';

import type { ChartController } from '#lib/chart/controller.ts';
import type { ChartRenderState, ChartLayout } from '#lib/chart/types.ts';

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
	| { type: 'magnet-override'; active: boolean }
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
	| { type: 'select-drawing'; drawingId: string | null }
	| { type: 'active-tool'; tool: DrawingTool }
	| { type: 'create-drawing'; draft: DrawingDraft }
	| { type: 'update-drawing'; drawingId: string; points: Drawing['points'] }
	| { type: 'delete-drawing' | 'open-settings'; drawingId: string };
export interface InteractionResult {
	cursor?: string;
	effects: InteractionEffect[];
}

interface DrawingMoveDragState {
	kind: 'move';
	drawingId: string;
	startSlot: number;
	startPrice: number;
	initialDrawing: Drawing;
	initialSlots: [number, number];
	changed: boolean;
}

interface DrawingResizeDragState {
	kind: 'resize';
	drawingId: string;
	handle: DrawingHandleId;
	initialDrawing: Drawing;
	changed: boolean;
}

type DrawingDragState = DrawingMoveDragState | DrawingResizeDragState;

/** DOM-independent gesture state. ChartController supplies navigation/projection operations. */
export class ChartInteraction {
	drawings: Drawing[] = [];
	lockAllDrawings = false;
	private pendingLockedClick: { id: string; x: number; y: number } | null = null;
	isDrawingLocked(id: string) {
		return this.lockAllDrawings || !!this.drawings.find((d) => d.id === id)?.locked;
	}
	setLockAllDrawings(locked: boolean) {
		if (this.lockAllDrawings === locked) return;
		this.cancelDrawingDrag();
		this.lockAllDrawings = locked;
		this.controller.markDirty();
	}

	private selectedDrawingId: string | null = null;
	private activeDrawingDrag: DrawingDragState | null = null;
	private activeTool: DrawingTool = 'pointer';
	private draft: DrawingDraft | null = null;
	private magnetMode: MagnetMode = { ...DEFAULT_MAGNET_MODE };
	private magnetOverride = false;
	private magnetPointer: Point | null = null;

	setMagnetMode(mode: MagnetMode): void {
		if (mode.enabled === this.magnetMode.enabled && mode.strength === this.magnetMode.strength)
			return;
		this.magnetMode = { ...mode };
		this.refreshDrawingPreview();
		this.controller.markDirty();
	}

	private priceChangingHandle(handle: DrawingHandleId): boolean {
		return handle !== 'e' && handle !== 'w';
	}

	getMagnetTarget(state: ChartRenderState, pointer = this.magnetPointer): MagnetTarget | null {
		if (
			!pointer ||
			this.magnetMode.enabled === this.magnetOverride ||
			this.pointers.size > 1 ||
			this.dragZone
		)
			return null;
		const drag = this.activeDrawingDrag;
		if (
			drag
				? drag.kind !== 'resize' || !this.priceChangingHandle(drag.handle)
				: this.activeTool === 'pointer'
		) {
			if (drag || this.pointers.size > 0) return null;
			const hit = hitTestDrawings(
				pointer.x,
				pointer.y,
				this.drawings,
				this.selectedDrawingId,
				state
			);
			if (hit?.kind !== 'handle' || !this.priceChangingHandle(hit.handle)) return null;
		}
		return resolveMagnetTarget(pointer, state, this.magnetMode.strength);
	}

	refreshDrawingPreview(): void {
		const pointer = this.magnetPointer;
		if (!pointer) return;
		if (this.draft) {
			const point = this.pixelToDrawingPoint(pointer.x, pointer.y);
			if (point) this.draft = updateDrawingDraft(this.draft, point);
		} else if (this.activeDrawingDrag?.kind === 'resize') {
			this.updateDrawingDrag(pointer.x, pointer.y);
		}
	}

	get draftDrawing(): DrawingDraft | null {
		return this.draft;
	}

	isIdle(): boolean {
		return (
			this.activeTool === 'pointer' &&
			this.pointers.size === 0 &&
			this.primaryPointerId === null &&
			this.dragZone === null &&
			this.lastPinch === null &&
			this.activeDrawingDrag === null &&
			this.draft === null
		);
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
	) {}

	setDrawings(
		drawings: Drawing[],
		identityReplacement?: { temporaryId: string; savedId: string } | null
	): void {
		if (
			this.activeDrawingDrag &&
			drawings.some(
				(d) => d.id === this.activeDrawingDrag?.drawingId && (d.locked || this.lockAllDrawings)
			)
		) {
			this.activeDrawingDrag = null;
			this.primaryPointerId = null;
			this.dragZone = null;
		}
		const drag = this.activeDrawingDrag;
		const previousId = drag?.drawingId;
		if (identityReplacement) {
			const { temporaryId, savedId } = identityReplacement;
			if (this.selectedDrawingId === temporaryId) this.selectedDrawingId = savedId;
			if (drag?.drawingId === temporaryId) {
				drag.drawingId = savedId;
				drag.initialDrawing = { ...drag.initialDrawing, id: savedId };
			}
		}
		// Pointer previews live in the interaction state machine until pointerup. A save
		// or style publication must not replace the coordinates under an active drag.
		const preview = this.drawings.find((d) => d.id === previousId);
		this.drawings =
			drag && preview
				? drawings.map((d) => (d.id === drag.drawingId ? { ...d, points: preview.points } : d))
				: drawings;
		if (this.selectedDrawingId !== null && !drawings.some((d) => d.id === this.selectedDrawingId)) {
			this.selectedDrawingId = null;
		}
		if (
			this.activeDrawingDrag !== null &&
			!drawings.some((d) => d.id === this.activeDrawingDrag?.drawingId)
		) {
			this.activeDrawingDrag = null;
			this.primaryPointerId = null;
			this.dragZone = null;
		}
		this.controller.markDirty();
	}

	getSelectedDrawingId(): string | null {
		return this.selectedDrawingId;
	}

	setSelectedDrawingId(drawingId: string | null): boolean {
		const nextId =
			drawingId !== null && this.drawings.some((d) => d.id === drawingId) ? drawingId : null;
		if (this.selectedDrawingId === nextId) return false;
		this.selectedDrawingId = nextId;
		this.controller.markDirty();
		return true;
	}

	private getProjectionContext(): DrawingProjectionContext {
		return this.controller.getRenderState();
	}

	private updateDrawing(drawingId: string, update: UpdateDrawingInput): boolean {
		const index = this.drawings.findIndex((drawing) => drawing.id === drawingId);
		if (index < 0 || this.isDrawingLocked(drawingId)) return false;
		const updated = this.drawings.slice();
		updated[index] = applyDrawingUpdate(this.drawings[index], update);
		this.drawings = updated;
		this.controller.markDirty();
		return true;
	}

	getDrawingGeometry(drawingId: string): DrawingGeometry | null {
		const drawing = this.drawings.find((drawing) => drawing.id === drawingId);
		return drawing ? resolveDrawingGeometry(drawing, this.getProjectionContext()) : null;
	}

	updateDrawingStyle(drawingId: string, style: Drawing['style']): boolean {
		return this.updateDrawing(drawingId, { style });
	}

	updateDrawingPoints(drawingId: string, points: Drawing['points']): boolean {
		return this.updateDrawing(drawingId, { points });
	}

	private hitTestDrawing(
		x: number,
		y: number,
		options?: HitTestDrawingsOptions
	): DrawingHitResult | null {
		const { layout } = this.getProjectionContext();
		if ((layout.rsiHeight ?? 0) > 0 && y >= layout.plotHeight) return null;
		return hitTestDrawings(
			x,
			y,
			this.drawings,
			this.selectedDrawingId,
			this.getProjectionContext(),
			{ ...options, lockAllDrawings: this.lockAllDrawings }
		);
	}

	private startDrawingMove(drawingId: string, x: number, y: number): boolean {
		const { candles, timeframe, layout } = this.getProjectionContext();
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing) return false;
		if (candles.length === 0 || layout.plotWidth <= 0 || layout.plotHeight <= 0) {
			return false;
		}

		const slot0 = timestampToIndex(drawing.points[0].time, candles, timeframe);
		const slot1 = timestampToIndex(drawing.points[1].time, candles, timeframe);
		if (slot0 === null || slot1 === null) return false;

		const startSlot = Math.round(this.controller.xToIndex(x));
		const startPrice = this.controller.yToPrice(y);
		if (!Number.isFinite(startPrice)) return false;

		this.activeDrawingDrag = {
			kind: 'move',
			initialDrawing: applyDrawingUpdate(drawing, { points: drawing.points }),
			drawingId,
			startSlot,
			startPrice: Math.max(MIN_DRAWING_PRICE, startPrice),
			initialSlots: [slot0, slot1],
			changed: false
		};
		return true;
	}

	private startDrawingResize(drawingId: string, handle: DrawingHandleId): boolean {
		const { candles, layout } = this.getProjectionContext();
		const drawing = this.drawings.find((d) => d.id === drawingId);
		if (!drawing) return false;
		if (candles.length === 0 || layout.plotWidth <= 0 || layout.plotHeight <= 0) {
			return false;
		}

		this.activeDrawingDrag = {
			kind: 'resize',
			drawingId,
			handle,
			initialDrawing: applyDrawingUpdate(drawing, { points: drawing.points }),
			changed: false
		};
		return true;
	}

	private updateDrawingDrag(x: number, y: number): boolean {
		const { layout } = this.getProjectionContext();
		const drag = this.activeDrawingDrag;
		if (!drag) return false;
		if ((layout.rsiHeight ?? 0) > 0 && y >= layout.plotHeight) return false;

		let nextPoints: Drawing['points'];

		if (drag.kind === 'move') {
			const currentSlot = Math.round(this.controller.xToIndex(x));
			const deltaSlots = currentSlot - drag.startSlot;

			const rawCurrentPrice = this.controller.yToPrice(y);
			if (!Number.isFinite(rawCurrentPrice)) return false;
			nextPoints = moveDrawingPoints(
				drag.initialDrawing,
				{
					deltaSlots,
					initialSlots: drag.initialSlots,
					startPrice: drag.startPrice,
					currentPrice: rawCurrentPrice
				},
				this.getProjectionContext()
			);
		} else {
			const point = this.pixelToDrawingPoint(x, y);
			if (!point) return false;
			if (drag.initialDrawing.type === 'ray') {
				const other = drag.initialDrawing.points[drag.handle === 'p1' ? 1 : 0];
				// Preserve an exact collision despite price/pixel round-trip rounding.
				if (
					!this.getMagnetTarget(this.controller.getRenderState(), { x, y }) &&
					point.time === other.time &&
					Math.abs(this.controller.priceToY(other.price) - y) < 1e-6
				)
					point.price = other.price;
			}
			nextPoints = resizeDrawingPoints(drag.initialDrawing, drag.handle, point);
		}

		const pointsChanged =
			nextPoints[0].time !== drag.initialDrawing.points[0].time ||
			nextPoints[1].time !== drag.initialDrawing.points[1].time ||
			Math.abs(nextPoints[0].price - drag.initialDrawing.points[0].price) > 1e-12 ||
			Math.abs(nextPoints[1].price - drag.initialDrawing.points[1].price) > 1e-12;

		drag.changed = pointsChanged;
		return this.updateDrawing(drag.drawingId, { points: nextPoints });
	}

	private commitDrawingDrag(): { id: string; points: Drawing['points'] } | null {
		const drag = this.activeDrawingDrag;
		if (!drag) return null;
		this.activeDrawingDrag = null;

		if (!drag.changed) return null;
		const drawing = this.drawings.find((d) => d.id === drag.drawingId);
		if (!drawing) return null;
		if (drawing.type === 'ray' && !validateRayPoints(drawing.points).ok) {
			this.updateDrawing(drag.drawingId, { points: drag.initialDrawing.points });
			return null;
		}

		return {
			id: drawing.id,
			points: [{ ...drawing.points[0] }, { ...drawing.points[1] }]
		};
	}

	private cancelDrawingDrag(): boolean {
		const drag = this.activeDrawingDrag;
		if (!drag) return false;
		this.activeDrawingDrag = null;

		const restored = this.updateDrawing(drag.drawingId, { points: drag.initialDrawing.points });
		if (!restored) {
			this.controller.markDirty();
		}
		return true;
	}

	setActiveTool(tool: DrawingTool): void {
		if (this.activeTool === tool && (tool !== 'pointer' || this.draftDrawing === null)) return;
		this.activeTool = tool;
		if (this.draftDrawing?.type !== tool) this.cancelPlacement();
		if (tool !== 'pointer') this.selectedDrawingId = null;
		this.controller.markDirty();
	}

	getActiveTool(): DrawingTool {
		return this.activeTool;
	}

	private pixelToDrawingPoint(x: number, y: number): DrawingPoint | null {
		const { candles, timeframe, layout } = this.getProjectionContext();
		if ((layout.rsiHeight ?? 0) > 0 && y >= layout.plotHeight) return null;
		if (candles.length === 0 || layout.plotWidth <= 0 || layout.plotHeight <= 0) {
			return null;
		}
		const slot = Math.round(this.controller.xToIndex(x));
		const time = indexToTimestamp(slot, candles, timeframe);
		if (time === null) return null;

		const rawPrice = this.controller.yToPrice(y);
		if (!Number.isFinite(rawPrice)) return null;
		const target = this.getMagnetTarget(this.controller.getRenderState(), { x, y });
		const price = target?.price ?? Math.max(MIN_DRAWING_PRICE, rawPrice);
		return { time, price };
	}

	private select(drawingId: string | null, effects: InteractionEffect[]): void {
		if (this.setSelectedDrawingId(drawingId)) {
			effects.push({ type: 'select-drawing', drawingId: this.getSelectedDrawingId() });
		}
	}

	private pointerDown(
		x: number,
		y: number,
		zone: ChartHitZone,
		effects: InteractionEffect[]
	): boolean {
		if (zone !== 'plot') return false;
		if (this.getActiveTool() !== 'pointer') return false;
		const hit = this.hitTestDrawing(x, y);
		if (hit && this.isDrawingLocked(hit.drawingId)) {
			this.pendingLockedClick = { id: hit.drawingId, x, y };
			return false;
		}
		if (hit?.kind === 'handle') {
			this.startDrawingResize(hit.drawingId, hit.handle);
			return true;
		}
		if (hit?.kind === 'border' || hit?.kind === 'interior') {
			this.select(hit.drawingId, effects);
			this.startDrawingMove(hit.drawingId, x, y);
			return true;
		}
		this.select(null, effects);
		return false;
	}

	private pointerMove(x: number, y: number, isPrimary: boolean): boolean {
		if (this.pendingLockedClick && isPrimary) {
			const pending = this.pendingLockedClick;
			if (Math.hypot(x - pending.x, y - pending.y) < 4) return true;
			this.pendingLockedClick = null;
			this.controller.panByPixels(x - pending.x, y - pending.y);
			this.pointers.set(this.primaryPointerId!, {
				...this.pointers.get(this.primaryPointerId!)!,
				x,
				y
			});
			return true;
		}

		if (this.activeDrawingDrag && isPrimary) {
			this.updateDrawingDrag(x, y);
			return true;
		}
		return false;
	}

	private pointerEnd(cancelled: boolean, effects: InteractionEffect[]): void {
		if (this.pendingLockedClick) {
			if (!cancelled) this.select(this.pendingLockedClick.id, effects);
			this.pendingLockedClick = null;
		}

		if (this.activeDrawingDrag) {
			if (cancelled) this.cancelDrawingDrag();
			else {
				const committed = this.commitDrawingDrag();
				if (committed)
					effects.push({
						type: 'update-drawing',
						drawingId: committed.id,
						points: committed.points
					});
			}
		}
	}

	private cancelForPinch(): void {
		this.pendingLockedClick = null;
		this.cancelDrawingDrag();
	}

	private keyDown(key: string, effects: InteractionEffect[]): 'handled' | 'cancel-drag' | null {
		if (key === 'Escape') {
			if (this.cancelDrawingDrag()) {
				return 'cancel-drag';
			}
			if (this.getSelectedDrawingId() !== null) {
				this.select(null, effects);
				return 'handled';
			}
		} else if (key === 'Delete' || key === 'Backspace') {
			const drawingId = this.getSelectedDrawingId();
			if (drawingId !== null) {
				if (this.isDrawingLocked(drawingId)) return 'handled';
				this.cancelDrawingDrag();
				this.setSelectedDrawingId(null);
				this.primaryPointerId = null;
				this.dragZone = null;
				effects.push(
					{ type: 'delete-drawing', drawingId },
					{ type: 'select-drawing', drawingId: null }
				);
				return 'handled';
			}
		}
		return null;
	}

	private doubleClick(
		x: number,
		y: number,
		zone: ChartHitZone,
		effects: InteractionEffect[]
	): boolean {
		if (zone !== 'plot' || this.getActiveTool() !== 'pointer') return false;
		const hit = this.hitTestDrawing(x, y, { includeUnselectedInterior: true });
		if (!hit) return false;
		this.select(hit.drawingId, effects);
		effects.push({ type: 'open-settings', drawingId: hit.drawingId });
		return true;
	}

	private drawingCursor(x: number, y: number, zone: ChartHitZone, hover: boolean): string | null {
		if (this.activeDrawingDrag?.kind === 'resize')
			return getHandleCursor(this.activeDrawingDrag.handle);
		if (this.activeDrawingDrag?.kind === 'move') return 'grabbing';
		if (hover && zone === 'plot' && this.getActiveTool() === 'pointer') {
			const hit = this.hitTestDrawing(x, y);
			if (hit && this.isDrawingLocked(hit.drawingId)) return null;
			if (hit?.kind === 'handle') return getHandleCursor(hit.handle);
			if (hit?.kind === 'border' || hit?.kind === 'interior') return 'move';
		}
		return null;
	}

	private cursor(zone: ChartHitZone, point: Point, dragging = false): string {
		const drawingCursor = this.drawingCursor(point.x, point.y, zone, !dragging);
		if (drawingCursor) return drawingCursor;
		if (zone === 'price-scale') return 'ns-resize';
		if (zone === 'time-scale') return 'ew-resize';
		if (zone === 'plot' || zone === 'rsi') return dragging ? 'grabbing' : 'crosshair';
		return 'default';
	}

	handle(command: InteractionCommand): InteractionResult {
		if (command.type === 'magnet-override') {
			this.magnetOverride = command.active;
			this.refreshDrawingPreview();
			this.controller.markDirty();
			return { effects: [] };
		}
		if (command.type === 'detach') {
			this.magnetOverride = false;
			this.magnetPointer = null;
			const effects: InteractionEffect[] = [...this.pointers.keys()].map((pointerId) => ({
				type: 'release-pointer',
				pointerId
			}));
			this.pointers.clear();
			this.primaryPointerId = null;
			this.dragZone = null;
			this.lastPinch = null;
			this.cancelPlacement();
			this.pointerEnd(true, effects);
			// Listener reattachment must preserve a stationary hover across Svelte updates.
			return { effects };
		}
		if (command.type === 'pointerleave') {
			this.magnetPointer = null;
			this.controller.clearCrosshair();
			return { effects: [] };
		}
		if (command.type === 'keydown') {
			if (command.key === 'Escape' || command.key === 'Delete' || command.key === 'Backspace') {
				this.magnetPointer = null;
				this.controller.markDirty();
			}
			const pointer =
				this.primaryPointerId === null ? undefined : this.pointers.get(this.primaryPointerId);
			const effects: InteractionEffect[] = [];
			if (command.key === 'Escape' && this.cancelPlacement()) {
				this.primaryPointerId = null;
				this.dragZone = null;
				return { cursor: 'crosshair', effects: [{ type: 'prevent-default' }] };
			}
			const drawingResult = this.keyDown(command.key, effects);
			if (drawingResult) {
				if (drawingResult === 'cancel-drag') {
					this.primaryPointerId = null;
					this.dragZone = null;
				}
				effects.unshift({ type: 'prevent-default' });
				return {
					cursor: pointer
						? this.cursor(
								hitTestZone(pointer.x, pointer.y, this.getProjectionContext().layout),
								pointer
							)
						: undefined,
					effects
				};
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
				if (this.doubleClick(command.x, command.y, zone, effects)) return { effects };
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
				this.magnetPointer = command;
				this.controller.setCrosshairPointer(command.x, command.y);
				if (command.pointerType === 'mouse' && command.button !== 0) return { effects: [] };
				this.pointers.set(command.pointerId, command);
				const effects: InteractionEffect[] = [
					{ type: 'capture-pointer', pointerId: command.pointerId }
				];
				const tool = this.controller.getActiveTool();
				if (this.pointers.size === 1 && zone === 'plot' && tool !== 'pointer') {
					const point = this.pixelToDrawingPoint(command.x, command.y);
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
				if (this.pointers.size === 1 && this.pointerDown(command.x, command.y, zone, effects)) {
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
					this.cancelForPinch();
					this.primaryPointerId = null;
					this.dragZone = null;
					this.lastPinch = this.pinchMetrics();
				}
				return this.pointers.size === 1
					? { cursor: this.cursor(zone, command, this.dragZone !== null), effects }
					: { cursor: 'crosshair', effects };
			}
			case 'pointermove': {
				this.magnetPointer = command;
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
					const point = this.pixelToDrawingPoint(command.x, command.y);
					if (point) {
						this.draft = updateDrawingDraft(this.draft, point);
						this.controller.markDirty();
					}
					return { effects: [] };
				}
				if (this.pointerMove(command.x, command.y, command.pointerId === this.primaryPointerId)) {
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
				return (this.pointers.size === 0 || (this.primaryPointerId === null && !this.lastPinch)) &&
					command.pointerType === 'mouse'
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
							command.type === 'pointerup' ? this.pixelToDrawingPoint(command.x, command.y) : null;
						const committed = point ? updateDrawingDraft(this.draft, point) : null;
						this.cancelPlacement();
						if (committed && (committed.type !== 'ray' || validateRayPoints(committed.points).ok)) {
							this.controller.setActiveTool('pointer');
							effects.push(
								{ type: 'active-tool', tool: 'pointer' },
								{ type: 'create-drawing', draft: committed }
							);
						}
					}
					if (
						command.type === 'pointerup' &&
						this.magnetMode.enabled !== this.magnetOverride &&
						this.activeDrawingDrag?.kind === 'resize'
					)
						this.updateDrawingDrag(command.x, command.y);
					this.magnetPointer = null;
					this.controller.markDirty();
					this.pointerEnd(command.type === 'pointercancel', effects);
					this.primaryPointerId = null;
					this.dragZone = null;
					return { cursor: this.cursor(zone, command), effects };
				}
				this.magnetPointer = null;
				this.controller.markDirty();
				return { effects };
			}
		}
	}
}
