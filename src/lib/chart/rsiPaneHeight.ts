export const MIN_RSI_PANE_HEIGHT = 0.15;
export const MAX_RSI_PANE_HEIGHT = 0.5;
export const DEFAULT_RSI_PANE_HEIGHT = 0.25;

export function isValidRsiPaneHeight(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= MIN_RSI_PANE_HEIGHT &&
		value <= MAX_RSI_PANE_HEIGHT
	);
}

export function clampRsiPaneHeight(fraction: number): number {
	return Math.max(MIN_RSI_PANE_HEIGHT, Math.min(MAX_RSI_PANE_HEIGHT, fraction));
}
