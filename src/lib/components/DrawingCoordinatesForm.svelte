<script lang="ts">
	import {
		formatTimestampForInput,
		parseTimestampFromInput,
		type TimezoneMode
	} from '#lib/chart/timezone.ts';
	import type { DrawingPoints } from '#lib/types/drawings.ts';

	interface Props {
		drawingId: string;
		points: DrawingPoints;
		timezone: TimezoneMode;
		priceDecimals?: number;
		identityReplacement?: { temporaryId: string; savedId: string } | null;
		pointLabels?: readonly [string, string];
		timezoneTestId?: string;
		price1Label?: string;
		price2Label?: string;
		time1Label?: string;
		time2Label?: string;
		showHeading?: boolean;
		validatePoints?: (points: DrawingPoints) => string | null;
		onCommitPoints: (points: DrawingPoints) => void;
	}

	let {
		drawingId,
		points,
		timezone,
		priceDecimals = undefined,
		identityReplacement = null,
		pointLabels = ['Point 1', 'Point 2'],
		timezoneTestId = 'settings-timezone-badge',
		price1Label = 'Price 1',
		price2Label = 'Price 2',
		time1Label = 'Time 1',
		time2Label = 'Time 2',
		showHeading = true,
		validatePoints = undefined,
		onCommitPoints
	}: Props = $props();

	const id = $props.id();

	function formatPriceForInput(price: number): string {
		const precision = Math.max(priceDecimals ?? 2, 6);
		return String(Number(price.toFixed(precision)));
	}

	function parsePriceInput(
		raw: string,
		label: string
	): { ok: true; value: number } | { ok: false; error: string } {
		const trimmed = raw.trim();
		if (trimmed.length === 0) {
			return { ok: false, error: `${label} is required.` };
		}
		const parsed = Number(trimmed);
		if (!Number.isFinite(parsed)) {
			return { ok: false, error: `${label} must be a valid number.` };
		}
		if (parsed <= 0) {
			return { ok: false, error: `${label} must be greater than 0.` };
		}
		return { ok: true, value: parsed };
	}

	// Track canonical drawing identity so optimistic-to-saved ID swaps do not reset unsaved drafts.
	const canonicalDrawingId = $derived(
		identityReplacement && drawingId === identityReplacement.savedId
			? identityReplacement.temporaryId
			: drawingId
	);

	const syncedPrice1 = $derived(formatPriceForInput(points[0].price));
	const syncedPrice2 = $derived(formatPriceForInput(points[1].price));
	const syncedTime1 = $derived(formatTimestampForInput(points[0].time, timezone));
	const syncedTime2 = $derived(formatTimestampForInput(points[1].time, timezone));

	let price1Input = $derived((void canonicalDrawingId, syncedPrice1));
	let price2Input = $derived((void canonicalDrawingId, syncedPrice2));
	let time1Input = $derived((void canonicalDrawingId, syncedTime1));
	let time2Input = $derived((void canonicalDrawingId, syncedTime2));
	let coordinatesError = $derived<string | null>(
		(void canonicalDrawingId,
		void syncedPrice1,
		void syncedPrice2,
		void syncedTime1,
		void syncedTime2,
		null)
	);

	const isDirty = $derived(
		price1Input !== syncedPrice1 ||
			price2Input !== syncedPrice2 ||
			time1Input !== syncedTime1 ||
			time2Input !== syncedTime2
	);

	function handleCoordinatesSubmit(event: SubmitEvent): void {
		event.preventDefault();

		const parsedPrice1 = parsePriceInput(price1Input, price1Label);
		if (!parsedPrice1.ok) {
			coordinatesError = parsedPrice1.error;
			return;
		}
		const parsedPrice2 = parsePriceInput(price2Input, price2Label);
		if (!parsedPrice2.ok) {
			coordinatesError = parsedPrice2.error;
			return;
		}
		const parsedTime1 = parseTimestampFromInput(time1Input, timezone);
		if (!parsedTime1.ok) {
			coordinatesError = `${time1Label}: ${parsedTime1.error}`;
			return;
		}
		const parsedTime2 = parseTimestampFromInput(time2Input, timezone);
		if (!parsedTime2.ok) {
			coordinatesError = `${time2Label}: ${parsedTime2.error}`;
			return;
		}

		const nextPoints: DrawingPoints = [
			{ time: parsedTime1.value, price: parsedPrice1.value },
			{ time: parsedTime2.value, price: parsedPrice2.value }
		];
		coordinatesError = validatePoints?.(nextPoints) ?? null;
		if (coordinatesError) return;
		onCommitPoints(nextPoints);
	}
</script>

<section
	aria-labelledby={showHeading ? `${id}-coordinates-heading` : undefined}
	aria-label={showHeading ? undefined : 'Coordinates'}
	class="space-y-3"
>
	<div class="flex items-center justify-between">
		{#if showHeading}
			<h3
				id="{id}-coordinates-heading"
				class="text-[11px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
			>
				Coordinates
			</h3>
		{:else}
			<span
				class="text-[11px] font-semibold tracking-wider text-[var(--ui-muted,#787b86)] uppercase"
			>
				Anchor Points
			</span>
		{/if}
		<span
			class="rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ui-muted,#787b86)]"
			data-testid={timezoneTestId}
		>
			{timezone === 'utc' ? 'UTC' : 'Local'}
		</span>
	</div>

	<form class="space-y-3" onsubmit={handleCoordinatesSubmit} novalidate>
		<fieldset class="space-y-1.5">
			<legend class="mb-1 text-[11px] font-medium text-[var(--ui-secondary,#b2b5be)]"
				>{pointLabels[0]}</legend
			>
			<div class="grid grid-cols-2 gap-2">
				<div class="space-y-1">
					<label for="{id}-price-1" class="block text-[11px] text-[var(--ui-muted,#787b86)]"
						>Price</label
					>
					<input
						id="{id}-price-1"
						type="text"
						inputmode="decimal"
						data-testid="settings-price-1"
						aria-label={price1Label}
						bind:value={price1Input}
						class="w-full rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
					/>
				</div>
				<div class="space-y-1">
					<label for="{id}-time-1" class="block text-[11px] text-[var(--ui-muted,#787b86)]"
						>Timestamp</label
					>
					<input
						id="{id}-time-1"
						type="text"
						data-testid="settings-time-1"
						aria-label={time1Label}
						placeholder="YYYY-MM-DD HH:mm"
						bind:value={time1Input}
						class="w-full rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
					/>
				</div>
			</div>
		</fieldset>

		<fieldset class="space-y-1.5">
			<legend class="mb-1 text-[11px] font-medium text-[var(--ui-secondary,#b2b5be)]"
				>{pointLabels[1]}</legend
			>
			<div class="grid grid-cols-2 gap-2">
				<div class="space-y-1">
					<label for="{id}-price-2" class="block text-[11px] text-[var(--ui-muted,#787b86)]"
						>Price</label
					>
					<input
						id="{id}-price-2"
						type="text"
						inputmode="decimal"
						data-testid="settings-price-2"
						aria-label={price2Label}
						bind:value={price2Input}
						class="w-full rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
					/>
				</div>
				<div class="space-y-1">
					<label for="{id}-time-2" class="block text-[11px] text-[var(--ui-muted,#787b86)]"
						>Timestamp</label
					>
					<input
						id="{id}-time-2"
						type="text"
						data-testid="settings-time-2"
						aria-label={time2Label}
						placeholder="YYYY-MM-DD HH:mm"
						bind:value={time2Input}
						class="w-full rounded border border-[var(--ui-border,#363a45)] bg-[var(--ui-canvas,#131722)] px-2 py-1 font-mono text-xs text-white focus:border-[var(--ui-accent,#2962ff)] focus:outline-none"
					/>
				</div>
			</div>
		</fieldset>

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
