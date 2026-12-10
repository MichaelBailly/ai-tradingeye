import type { RectangleStyle } from '#lib/types/drawings.ts';

export function clampOpacityPercent(percent: number): number {
	return Math.max(0, Math.min(1, Math.round(percent) / 100));
}

export function opacityToPercent(opacity: number): number {
	return Math.round(opacity * 100);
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

	const readOpacity = (event: Event): number =>
		clampOpacityPercent(Number((event.currentTarget as HTMLInputElement).value));

	return {
		onBorderColorInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { borderColor: readColor(event) }));
		},
		onBorderColorChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { borderColor: readColor(event) }));
		},
		onBorderOpacityInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { borderOpacity: readOpacity(event) }));
		},
		onBorderOpacityChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { borderOpacity: readOpacity(event) }));
		},
		onBorderWidthSelect: (borderWidth: number): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { borderWidth }));
		},
		onFillColorInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { fillColor: readColor(event) }));
		},
		onFillColorChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { fillColor: readColor(event) }));
		},
		onFillOpacityInput: (event: Event): void => {
			onPreviewStyle(patchRectangleStyle(getStyle(), { fillOpacity: readOpacity(event) }));
		},
		onFillOpacityChange: (event: Event): void => {
			onCommitStyle(patchRectangleStyle(getStyle(), { fillOpacity: readOpacity(event) }));
		}
	};
}
