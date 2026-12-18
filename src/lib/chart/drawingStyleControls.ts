import type { RectangleStyle } from '#lib/types/drawings.ts';

export function opacityToPercent(opacity: number): number {
	return opacity * 100;
}

export function patchRectangleStyle(
	style: RectangleStyle,
	patch: Partial<RectangleStyle>
): RectangleStyle {
	return {
		...style,
		...patch
	};
}

export interface RectangleStyleControlCallbacks {
	getStyle: () => RectangleStyle;
	onPreviewStyle: (style: RectangleStyle) => void;
	onCommitStyle: (style: RectangleStyle) => void;
}

export function createRectangleStyleHandlers({
	getStyle,
	onPreviewStyle,
	onCommitStyle
}: RectangleStyleControlCallbacks) {
	const readColor = (event: Event): string =>
		(event.currentTarget as HTMLInputElement).value.toLowerCase();

	return {
		onBorderColorInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { borderColor: readColor(event) }));
		},
		onBorderColorChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { borderColor: readColor(event) }));
		},

		onBorderWidthSelect: (borderWidth: number): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { borderWidth }));
		},
		onFillColorInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { fillColor: readColor(event) }));
		},
		onFillColorChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { fillColor: readColor(event) }));
		}
	};
}
