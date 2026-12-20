<script lang="ts">
	import DrawingLockControl from './DrawingLockControl.svelte';
	import DrawingTemplateControls from './DrawingTemplateControls.svelte';
	import SettingsDialog from './SettingsDialog.svelte';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import DrawingCoordinatesForm from './DrawingCoordinatesForm.svelte';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import type { TimezoneMode } from '#lib/chart/timezone.ts';
	import {
		DEFAULT_RAY_STYLE,
		validateRayPoints,
		type RayDrawing,
		type RayStyle,
		type DrawingPoints
	} from '#lib/types/drawings.ts';

	interface Props {
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		drawing: RayDrawing;
		timezone: TimezoneMode;
		priceDecimals?: number;
		identityReplacement?: { temporaryId: string; savedId: string } | null;
		onPreviewStyle: (style: RayStyle, deferSave?: boolean) => void;
		onCommitStyle: (style: RayStyle) => void;
		onApplyTemplate: (template: DrawingTemplate<'ray'>) => void;
		templateCollection?: DrawingTemplateCollection;
		onCommitPoints: (points: DrawingPoints) => void;
		onClose: () => void;
	}
	let {
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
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
	const widths = [1, 2, 3, 4].map((value) => ({ value, label: `${value}px` }));
	const strokes = [
		{ value: 'solid', label: 'Solid' },
		{ value: 'dashed', label: 'Dashed' },
		{ value: 'dotted', label: 'Dotted' }
	] as const;
	function validatePoints(points: DrawingPoints): string | null {
		const result = validateRayPoints(points);
		return result.ok ? null : result.error;
	}
</script>

<SettingsDialog
	resetDisabled={locked}
	title="Ray Settings"
	titleId="ray-settings-title"
	closeLabel="Close settings"
	backdropTestId="ray-settings-backdrop"
	modalTestId="ray-settings-modal"
	drawingId={drawing.id}
	size="sm"
	onReset={() => onCommitStyle({ ...DEFAULT_RAY_STYLE })}
	{onClose}
>
	<div class="mb-4 flex items-center justify-between text-xs text-[var(--ui-muted,#787b86)]">
		<span>{locked ? 'Drawing locked — read-only' : 'Drawing Lock'}</span>
		<DrawingLockControl {locked} {lockAllDrawings} onToggle={onToggleLock} />
	</div>
	<DrawingTemplateControls
		type="ray"
		style={drawing.style}
		onApply={onApplyTemplate}
		collection={templateCollection}
		readOnly={locked}
	/>
	<fieldset disabled={locked} class="min-w-0 border-0 p-0">
		<div class="space-y-4">
			<ColorSliderRow
				id="ray-line-color"
				label="Line"
				color={drawing.style.color}
				colorLabel="Line color"
				onColorInput={(color: string) => onPreviewStyle({ ...drawing.style, color })}
				onColorChange={(color: string) => onCommitStyle({ ...drawing.style, color })}
				value={drawing.style.opacity * 100}
				sliderLabel="Line opacity"
				onValueInput={(pct: number) =>
					onPreviewStyle({ ...drawing.style, opacity: pct / 100 }, true)}
				onValueChange={(pct: number) => onCommitStyle({ ...drawing.style, opacity: pct / 100 })}
			/>
			<div class="flex items-center justify-between gap-3">
				<span class="text-xs text-[var(--ui-text,#d1d4dc)]">Line width</span>
				<SegmentedControl
					label="Line width"
					options={widths}
					value={drawing.style.lineWidth}
					onChange={(lineWidth: number) => onCommitStyle({ ...drawing.style, lineWidth })}
				/>
			</div>
			<div class="flex items-center justify-between gap-3">
				<span class="text-xs text-[var(--ui-text,#d1d4dc)]">Line style</span>
				<SegmentedControl
					label="Line style"
					options={strokes}
					value={drawing.style.lineStyle}
					onChange={(lineStyle: RayStyle['lineStyle']) =>
						onCommitStyle({ ...drawing.style, lineStyle })}
				/>
			</div>
			<hr class="border-[var(--ui-divider,#2a2e39)]" />
			<DrawingCoordinatesForm
				drawingId={drawing.id}
				points={drawing.points}
				{timezone}
				{priceDecimals}
				{identityReplacement}
				{validatePoints}
				pointLabels={['Origin', 'Direction point']}
				price1Label="Origin price"
				time1Label="Origin time"
				price2Label="Direction point price"
				time2Label="Direction point time"
				{onCommitPoints}
			/>
		</div>
	</fieldset>
</SettingsDialog>
