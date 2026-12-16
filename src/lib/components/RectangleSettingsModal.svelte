<script lang="ts">
	import DrawingTemplateControls from './DrawingTemplateControls.svelte';
	import SettingsDialog from './SettingsDialog.svelte';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import DrawingCoordinatesForm from './DrawingCoordinatesForm.svelte';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import { opacityToPercent } from '#lib/chart/drawingStyleControls.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import {
		DEFAULT_RECTANGLE_STYLE,
		type RectangleDrawing,
		type RectanglePoints,
		type RectangleStyle
	} from '#lib/types/drawings.ts';

	interface Props {
		drawing: RectangleDrawing;
		timezone: TimezoneMode;
		priceDecimals?: number;
		identityReplacement?: { temporaryId: string; savedId: string } | null;
		onPreviewStyle: (style: RectangleStyle) => void;
		onCommitStyle: (style: RectangleStyle) => void;
		onApplyTemplate: (template: DrawingTemplate<'rectangle'>) => void;
		templateCollection?: DrawingTemplateCollection;
		onCommitPoints: (points: RectanglePoints) => void;
		onClose: () => void;
	}

	let {
		drawing,
		timezone,
		priceDecimals = undefined,
		identityReplacement = null,
		onPreviewStyle,
		onCommitStyle,
		onApplyTemplate,
		templateCollection = undefined,
		onCommitPoints,
		onClose
	}: Props = $props();

	const BORDER_WIDTH_OPTIONS = [
		{ value: 1, label: '1px', testId: 'settings-border-width-1' },
		{ value: 2, label: '2px', testId: 'settings-border-width-2' },
		{ value: 3, label: '3px', testId: 'settings-border-width-3' },
		{ value: 4, label: '4px', testId: 'settings-border-width-4' }
	] as const;

	const borderOpacityPct = $derived(opacityToPercent(drawing.style.borderOpacity));
	const fillOpacityPct = $derived(opacityToPercent(drawing.style.fillOpacity));

	function normalizeOpacity(percent: number): number {
		return Math.round(Math.min(100, Math.max(0, percent))) / 100;
	}

	function handleReset(): void {
		onCommitStyle({ ...DEFAULT_RECTANGLE_STYLE });
	}
</script>

<SettingsDialog
	title="Rectangle Settings"
	titleId="rectangle-settings-title"
	closeLabel="Close settings"
	closeTestId="settings-close-btn"
	backdropTestId="rectangle-settings-backdrop"
	modalTestId="rectangle-settings-modal"
	drawingId={drawing.id}
	size="sm"
	onReset={handleReset}
	{onClose}
>
	<div class="space-y-4">
		<DrawingTemplateControls
			type="rectangle"
			style={drawing.style}
			onApply={onApplyTemplate}
			collection={templateCollection}
		/>

		<section aria-labelledby="settings-style-heading" class="space-y-3">
			<h3
				id="settings-style-heading"
				class="text-[11px] font-semibold tracking-wider text-[#787b86] uppercase"
			>
				Style
			</h3>

			<div class="space-y-2.5">
				<ColorSliderRow
					id="settings-border-color-input"
					label="Border"
					color={drawing.style.borderColor}
					colorLabel="Border color"
					colorTestId="settings-border-color"
					onColorInput={(borderColor: string) => onPreviewStyle({ ...drawing.style, borderColor })}
					onColorChange={(borderColor: string) => onCommitStyle({ ...drawing.style, borderColor })}
					value={borderOpacityPct}
					sliderLabel="Border opacity"
					sliderTestId="settings-border-opacity"
					valueTestId="settings-border-opacity-value"
					onValueInput={(pct: number) =>
						onPreviewStyle({ ...drawing.style, borderOpacity: normalizeOpacity(pct) })}
					onValueChange={(pct: number) =>
						onCommitStyle({ ...drawing.style, borderOpacity: normalizeOpacity(pct) })}
				/>

				<div
					class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[132px_1fr]"
				>
					<span class="text-xs text-[#d1d4dc]">Border width</span>
					<SegmentedControl
						label="Border width"
						options={BORDER_WIDTH_OPTIONS}
						value={drawing.style.borderWidth}
						onChange={(borderWidth: number) => onCommitStyle({ ...drawing.style, borderWidth })}
					/>
				</div>

				<ColorSliderRow
					id="settings-fill-color-input"
					label="Fill"
					color={drawing.style.fillColor}
					colorLabel="Fill color"
					colorTestId="settings-fill-color"
					onColorInput={(fillColor: string) => onPreviewStyle({ ...drawing.style, fillColor })}
					onColorChange={(fillColor: string) => onCommitStyle({ ...drawing.style, fillColor })}
					value={fillOpacityPct}
					sliderLabel="Fill opacity"
					sliderTestId="settings-fill-opacity"
					valueTestId="settings-fill-opacity-value"
					onValueInput={(pct: number) =>
						onPreviewStyle({ ...drawing.style, fillOpacity: normalizeOpacity(pct) })}
					onValueChange={(pct: number) =>
						onCommitStyle({ ...drawing.style, fillOpacity: normalizeOpacity(pct) })}
				/>
			</div>
		</section>

		<hr class="border-[#2a2e39]" />

		<DrawingCoordinatesForm
			drawingId={drawing.id}
			points={drawing.points}
			{timezone}
			{priceDecimals}
			{identityReplacement}
			pointLabels={['Point 1', 'Point 2']}
			timezoneTestId="settings-timezone-badge"
			price1Label="Price 1"
			price2Label="Price 2"
			time1Label="Time 1"
			time2Label="Time 2"
			{onCommitPoints}
		/>
	</div>
</SettingsDialog>
