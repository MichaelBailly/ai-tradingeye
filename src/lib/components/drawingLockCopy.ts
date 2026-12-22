export const LOCK_ALL_DRAWINGS_TOOLTIP =
	'All Drawings are locked in the left toolbar. Turn off Lock All Drawings to change this lock.';

export function drawingLockLabel(locked: boolean): string {
	return locked ? 'Unlock Drawing' : 'Lock Drawing';
}

export function drawingLockTooltip(locked: boolean, lockAllDrawings: boolean): string {
	return lockAllDrawings ? LOCK_ALL_DRAWINGS_TOOLTIP : drawingLockLabel(locked);
}
