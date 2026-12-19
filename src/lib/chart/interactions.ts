import type { Drawing, DrawingTool, DrawingDraft } from '#lib/types/drawings.ts';
import { shouldSuppressChartShortcuts } from '#lib/utils/keyboard.ts';
import type { ChartController } from '#lib/chart/controller.ts';
import type { InteractionCommand, InteractionResult } from '#lib/chart/chartInteraction.ts';

// Preserve the existing import location for callers while hit testing lives in the pure module.
export { hitTestZone, type ChartHitZone } from '#lib/chart/chartInteraction.ts';

export interface ChartInteractionOptions {
	keyboardTarget?: Window | HTMLElement | null;
	onCreateDrawing?: (draft: DrawingDraft) => void;
	onActiveToolChange?: (tool: DrawingTool) => void;
	onSelectedDrawingChange?: (drawingId: string | null) => void;
	onUpdateDrawingPoints?: (drawingId: string, points: Drawing['points']) => void;
	onDeleteDrawing?: (drawingId: string) => void;
	onOpenSettings?: (drawingId: string) => void;
	onCopyDrawing?: () => boolean;
	onPasteDrawing?: () => boolean;
}

/** Browser event translation and effects only; all gesture state belongs to ChartController. */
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
	const local = (event: MouseEvent) => {
		const rect = canvas.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	};
	const apply = (result: InteractionResult, event?: Event) => {
		if (result.cursor !== undefined) canvas.style.cursor = result.cursor;
		for (const effect of result.effects) {
			switch (effect.type) {
				case 'prevent-default':
					event?.preventDefault();
					break;
				case 'capture-pointer':
				case 'release-pointer':
					try {
						if (effect.type === 'capture-pointer') canvas.setPointerCapture(effect.pointerId);
						else if (canvas.hasPointerCapture?.(effect.pointerId))
							canvas.releasePointerCapture(effect.pointerId);
					} catch {
						// Synthetic events and pointers already released by the browser cannot be captured/released.
					}
					break;
				case 'active-tool':
					options.onActiveToolChange?.(effect.tool);
					break;
				case 'create-drawing':
					options.onCreateDrawing?.(effect.draft);
					break;
				case 'select-drawing':
					options.onSelectedDrawingChange?.(effect.drawingId);
					break;
				case 'update-drawing':
					options.onUpdateDrawingPoints?.(effect.drawingId, effect.points);
					break;
				case 'delete-drawing':
					options.onDeleteDrawing?.(effect.drawingId);
					break;
				case 'open-settings':
					options.onOpenSettings?.(effect.drawingId);
					break;
			}
		}
	};
	const dispatch = (command: InteractionCommand, event?: Event) =>
		controller.interact(command, (result) => apply(result, event));
	const onPointerDown = (event: PointerEvent) =>
		dispatch(
			{
				type: 'pointerdown',
				...local(event),
				pointerId: event.pointerId,
				pointerType: event.pointerType,
				button: event.button
			},
			event
		);
	const onPointerMove = (event: PointerEvent) =>
		dispatch(
			{
				type: 'pointermove',
				...local(event),
				pointerId: event.pointerId,
				pointerType: event.pointerType
			},
			event
		);
	const onPointerUp = (event: PointerEvent) =>
		dispatch({ type: 'pointerup', ...local(event), pointerId: event.pointerId }, event);
	const onPointerCancel = (event: PointerEvent) =>
		dispatch({ type: 'pointercancel', ...local(event), pointerId: event.pointerId }, event);
	const onPointerLeave = () => dispatch({ type: 'pointerleave' });
	const onDoubleClick = (event: MouseEvent) =>
		dispatch({ type: 'dblclick', ...local(event) }, event);
	const onWheel = (event: WheelEvent) =>
		dispatch(
			{
				type: 'wheel',
				...local(event),
				deltaX: event.deltaX,
				deltaY: event.deltaY,
				deltaMode: event.deltaMode,
				ctrlKey: event.ctrlKey
			},
			event
		);
	const onKeyUp = (event: Event) => {
		if (event instanceof KeyboardEvent && event.key === 'Control')
			dispatch({ type: 'magnet-override', active: false });
	};
	const onBlur = () => dispatch({ type: 'magnet-override', active: false });
	const onKeyDown = (event: Event) => {
		if (!(event instanceof KeyboardEvent)) return;
		if (event.defaultPrevented || shouldSuppressChartShortcuts(event.target)) return;
		if (event.key === 'Control') {
			dispatch({ type: 'magnet-override', active: true });
			return;
		}
		if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
			const key = event.key.toLowerCase();
			const handled =
				controller.canCopyPaste() &&
				((key === 'c' && options.onCopyDrawing?.() === true) ||
					(key === 'v' && options.onPasteDrawing?.() === true));
			if (handled) event.preventDefault();
			return;
		}
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		dispatch({ type: 'keydown', key: event.key }, event);
	};

	canvas.addEventListener('wheel', onWheel, { passive: false });
	canvas.addEventListener('pointerdown', onPointerDown);
	canvas.addEventListener('pointermove', onPointerMove);
	canvas.addEventListener('pointerup', onPointerUp);
	canvas.addEventListener('pointercancel', onPointerCancel);
	canvas.addEventListener('pointerleave', onPointerLeave);
	canvas.addEventListener('dblclick', onDoubleClick);
	keyboardTarget?.addEventListener('keydown', onKeyDown);
	keyboardTarget?.addEventListener('keyup', onKeyUp);
	keyboardTarget?.addEventListener('blur', onBlur);

	return () => {
		canvas.removeEventListener('wheel', onWheel);
		canvas.removeEventListener('pointerdown', onPointerDown);
		canvas.removeEventListener('pointermove', onPointerMove);
		canvas.removeEventListener('pointerup', onPointerUp);
		canvas.removeEventListener('pointercancel', onPointerCancel);
		canvas.removeEventListener('pointerleave', onPointerLeave);
		canvas.removeEventListener('dblclick', onDoubleClick);
		keyboardTarget?.removeEventListener('keydown', onKeyDown);
		keyboardTarget?.removeEventListener('keyup', onKeyUp);
		keyboardTarget?.removeEventListener('blur', onBlur);
		dispatch({ type: 'detach' });
	};
}
