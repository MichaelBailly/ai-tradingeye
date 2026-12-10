/**
 * Snaps a CSS pixel coordinate to a half-pixel boundary for crisp 1px Canvas lines.
 */
export function snapPixel(value: number): number {
	return Math.floor(value) + 0.5;
}
