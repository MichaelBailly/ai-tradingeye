<script lang="ts">
	import DrawingLockControl from './DrawingLockControl.svelte';
	import DrawingTemplateControls from './DrawingTemplateControls.svelte';
	import SettingsDialog from './SettingsDialog.svelte';
	import ColorSliderRow from './ColorSliderRow.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
	import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
	import {
		DEFAULT_HORIZONTAL_LINE_STYLE,
		type HorizontalLineDrawing,
		type HorizontalLinePoints,
		type HorizontalLineStyle
	} from '#lib/types/drawings.ts';

	interface Props {
		locked?: boolean;
		lockAllDrawings?: boolean;
		onToggleLock?: () => void;
		drawing: HorizontalLineDrawing;
		priceDecimals?: number;
		identityReplacement?: { temporaryId: string; savedId: string } | null;
		onPreviewStyle: (style: HorizontalLineStyle, deferSave?: boolean) => void;
		onCommitStyle: (style: HorizontalLineStyle) => void;
		onApplyTemplate: (template: DrawingTemplate<'horizontal_line'>) => void;
		templateCollection?: DrawingTemplateCollection;
		onCommitPoints: (points: HorizontalLinePoints) => void;
		onClose: () => void;
	}
	let {
		locked = false,
		lockAllDrawings = false,
		onToggleLock = () => {},
		drawing,
		priceDecimals = undefined,
		identityReplacement = null,
		onPreviewStyle,
		onCommitStyle,
		onApplyTemplate,
		templateCollection = undefined,
		onCommitPoints,
		onClose
	}: Props = $props();

	const id = $props.id();
	const widths = [1, 2, 3, 4].map((value) => ({ value, label: `${value}px` }));
	const strokes = [
		{ value: 'solid', label: 'Solid' },
		{ value: 'dashed', label: 'Dashed' },
		{ value: 'dotted', label: 'Dotted' }
	] as const;

	function formatPriceForInput(price: number): string {
		const precision = Math.max(priceDecimals ?? 2, 6);
		return String(Number(price.toFixed(precision)));
	}

	function parsePriceInput(
		raw: string
	): { ok: true; value: number } | { ok: false; error: string } {
		const trimmed = raw.trim();
		if (trimmed.length === 0) {
			return { ok: false, error: 'Price is required.' };
		}
		const parsed = Number(trimmed);
		if (!Number.isFinite(parsed)) {
			return { ok: false, error: 'Price must be a valid number.' };
		}
		if (parsed <= 0) {
			return { ok: false, error: 'Price must be greater than 0.' };
		}
		return { ok: true, value: parsed };
	}

	// Track canonical drawing identity so optimistic-to-saved ID swaps do not reset unsaved drafts.
	const canonicalDrawingId = $derived(
		identityReplacement && drawing.id === identityReplacement.savedId
			? identityReplacement.temporaryId
			: drawing.id
	);

	const syncedPrice = $derived(formatPriceForInput(drawing.points[0].price));
	let priceInput = $derived((void canonicalDrawingId, syncedPrice));
	let coordinatesError = $derived<string | null>(
		(void canonicalDrawingId, void syncedPrice, null)
	);
	const isDirty = $derived(priceInput !== syncedPrice);

	function handleCoordinatesSubmit(event: SubmitEvent): void {
		event.preventDefault();
		const parsed = parsePriceInput(priceInput);
		if (!parsed.ok) {
			coordinatesError = parsed.error;
			return;
		}
		coordinatesError = null;
		onCommitPoints([{ time: drawing.points[0].time, price: parsed.value }]);
	}
</script>

<SettingsDialog
	resetDisabled={locked}
	title="Horizontal Line Settings"
	titleId="horizontal-line-settings-title"
	closeLabel="Close settings"
	backdropTestId="horizontal-line-settings-backdrop"
	modalTestId="horizontal-line-settings-modal"
	drawingId={drawing.id}
	size="sm"
	onReset={() => onCommitStyle({ ...DEFAULT_HORIZONTAL_LINE_STYLE })}
	{onClose}
>
	<div class="mb-4 flex items-center justify-between text-xs text-[var(--ui-muted,#787b86)]">
		<span>{locked ? 'Drawing locked — read-only' : 'Drawing Lock'}</span>
		<DrawingLockControl {locked} {lockAllDrawings} onToggle={onToggleLock} />
	</div>
	<DrawingTemplateControls
		type="horizontal_line"
		style={drawing.style}
		onApply={onApplyTemplate}
		collection={templateCollection}
		readOnly={locked}
	/>
	<fieldset disabled={locked} class="min-w-0 border-0 p-0">
		<div class="space-y-4">
			<ColorSliderRow
				id="horizontal-line-color"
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
					onChange={(lineStyle: HorizontalLineStyle['lineStyle']) =>
						onCommitStyle({ ...drawing.style, lineStyle })}
				/>
			</div>
			<label class="flex items-center justify-between gap-3 text-xs text-[var(--ui-text,#d1d4dc)]">
				<span>Show price label</span>
				<input
					type="checkbox"
					data-testid="horizontal-line-show-price-label"
					aria-label="Show price label"
					checked={drawing.style.showPriceLabel}
					onchange={(event) =>
						onCommitStyle({
							...drawing.style,
							showPriceLabel: event.currentTarget.checked
						})}
					class="h-4 w-4 accent-[var(--ui-accent,#2962ff)]"
				/>
			</label>
			<hr class="border-[var(--ui-divider,#2a2e39)]" />
			<section aria-labelledby="{id}-coordinates-heading" class="space-y-3">
				<h3
					id="{id}-coordinates-heading"
					class="text-[11px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
				>
					Coordinates
				</h3>
				<form class="space-y-3" onsubmit={handleCoordinatesSubmit} novalidate>
					<div class="space-y-1">
						<label for="{id}-price" class="block text-[11px] text-[var(--ui-muted,#787b86)]">
							Price
						</label>
						<input
							id="{id}-price"
							type="text"
							inputmode="decimal"
							data-testid="settings-price-1"
							aria-label="Price"
							bind:value={priceInput}
							class="w-full rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
						/>
					</div>

					{#if coordinatesError}
						<p
							role="alert"
							data-testid="settings-coordinates-error"
							class="rounded border border-[#ef5350]/40 bg-[#ef5350]/10 px-2.5 py-1.5 text-[11px] text-[#ef5350]"
						>
							{coordinatesError}
						</p>
					{/if}

					<div class="flex items-center justify-end gap-2 pt-1">
						<button
							type="submit"
							disabled={!isDirty}
							aria-label="Apply Coordinates"
							data-testid="settings-apply-coordinates"
							class="rounded bg-[var(--ui-accent,#2962ff)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--ui-accent-hover,#1e53e5)] disabled:cursor-not-allowed disabled:opacity-40"
						>
							Apply Coordinates
						</button>
					</div>
				</form>
			</section>
		</div>
	</fieldset>
</SettingsDialog>
