<script lang="ts">
	import {
		formatTimestampForInput,
		parseTimestampFromInput,
		type TimezoneMode
	} from '#lib/chart/timezone.ts';
	import type { RectangleDrawing, RectanglePoints, RectangleStyle } from '#lib/types/drawings.ts';

	interface Props {
		drawing: RectangleDrawing;
		timezone: TimezoneMode;
		priceDecimals?: number;
		onPreviewStyle: (style: RectangleStyle) => void;
		onCommitStyle: (style: RectangleStyle) => void;
		onCommitPoints: (points: RectanglePoints) => void;
		onClose: () => void;
	}

	let {
		drawing,
		timezone,
		priceDecimals = undefined,
		onPreviewStyle,
		onCommitStyle,
		onCommitPoints,
		onClose
	}: Props = $props();

	const BORDER_WIDTHS = [1, 2, 3, 4] as const;

	let modalEl: HTMLDivElement | undefined = $state();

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

	let price1Input = $state('');
	let price2Input = $state('');
	let time1Input = $state('');
	let time2Input = $state('');
	let coordinatesError = $state<string | null>(null);

	$effect(() => {
		const p0 = drawing.points[0];
		const p1 = drawing.points[1];
		const tz = timezone;
		price1Input = formatPriceForInput(p0.price);
		price2Input = formatPriceForInput(p1.price);
		time1Input = formatTimestampForInput(p0.time, tz);
		time2Input = formatTimestampForInput(p1.time, tz);
		coordinatesError = null;
	});

	function handleCoordinatesSubmit(event: SubmitEvent): void {
		event.preventDefault();

		const parsedPrice1 = parsePriceInput(price1Input, 'Price 1');
		if (!parsedPrice1.ok) {
			coordinatesError = parsedPrice1.error;
			return;
		}
		const parsedPrice2 = parsePriceInput(price2Input, 'Price 2');
		if (!parsedPrice2.ok) {
			coordinatesError = parsedPrice2.error;
			return;
		}
		const parsedTime1 = parseTimestampFromInput(time1Input, timezone);
		if (!parsedTime1.ok) {
			coordinatesError = `Time 1: ${parsedTime1.error}`;
			return;
		}
		const parsedTime2 = parseTimestampFromInput(time2Input, timezone);
		if (!parsedTime2.ok) {
			coordinatesError = `Time 2: ${parsedTime2.error}`;
			return;
		}

		coordinatesError = null;
		onCommitPoints([
			{ time: parsedTime1.value, price: parsedPrice1.value },
			{ time: parsedTime2.value, price: parsedPrice2.value }
		]);
	}

	const borderOpacityPct = $derived(Math.round(drawing.style.borderOpacity * 100));
	const fillOpacityPct = $derived(Math.round(drawing.style.fillOpacity * 100));

	function nextStyleWith(patch: Partial<RectangleStyle>): RectangleStyle {
		return {
			...drawing.style,
			...patch
		};
	}

	function handleBorderColorInput(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onPreviewStyle(nextStyleWith({ borderColor: value }));
	}

	function handleBorderColorChange(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onCommitStyle(nextStyleWith({ borderColor: value }));
	}

	function handleBorderOpacityInput(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onPreviewStyle(nextStyleWith({ borderOpacity: opacity }));
	}

	function handleBorderOpacityChange(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onCommitStyle(nextStyleWith({ borderOpacity: opacity }));
	}

	function handleBorderWidthSelect(width: number): void {
		onCommitStyle(nextStyleWith({ borderWidth: width }));
	}

	function handleFillColorInput(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onPreviewStyle(nextStyleWith({ fillColor: value }));
	}

	function handleFillColorChange(event: Event): void {
		const value = (event.currentTarget as HTMLInputElement).value.toLowerCase();
		onCommitStyle(nextStyleWith({ fillColor: value }));
	}

	function handleFillOpacityInput(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onPreviewStyle(nextStyleWith({ fillOpacity: opacity }));
	}

	function handleFillOpacityChange(event: Event): void {
		const pct = Number((event.currentTarget as HTMLInputElement).value);
		const opacity = Math.max(0, Math.min(1, Math.round(pct) / 100));
		onCommitStyle(nextStyleWith({ fillOpacity: opacity }));
	}

	function stopPropagation(event: Event): void {
		event.stopPropagation();
	}

	function handleBackdropPointerDown(event: PointerEvent): void {
		event.stopPropagation();
		if (event.target === event.currentTarget) {
			onClose();
		}
	}

	$effect(() => {
		const handleWindowKeyDown = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				onClose();
			}
		};

		window.addEventListener('keydown', handleWindowKeyDown, { capture: true });
		return () => {
			window.removeEventListener('keydown', handleWindowKeyDown, { capture: true });
		};
	});
</script>

<div
	role="presentation"
	data-testid="rectangle-settings-backdrop"
	data-suppress-chart-shortcuts="true"
	class="rectangle-settings-backdrop absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4"
	onpointerdown={handleBackdropPointerDown}
	onpointerup={stopPropagation}
	onmousedown={stopPropagation}
	ondblclick={stopPropagation}
	onwheel={stopPropagation}
>
	<div
		bind:this={modalEl}
		role="dialog"
		aria-modal="true"
		aria-labelledby="rectangle-settings-title"
		tabindex="-1"
		data-testid="rectangle-settings-modal"
		data-drawing-id={drawing.id}
		data-suppress-chart-shortcuts="true"
		class="rectangle-settings-modal w-full max-w-[380px] rounded-lg border border-[#363a45] bg-[#1e222d] text-xs text-[#d1d4dc] shadow-2xl"
		onpointerdown={stopPropagation}
		onpointerup={stopPropagation}
		onmousedown={stopPropagation}
		ondblclick={stopPropagation}
		onwheel={stopPropagation}
	>
		<header class="flex items-center justify-between border-b border-[#2a2e39] px-4 py-2.5">
			<h2 id="rectangle-settings-title" class="text-sm font-semibold text-white">
				Rectangle Settings
			</h2>
			<button
				type="button"
				data-testid="settings-close-btn"
				aria-label="Close settings"
				title="Close"
				onclick={onClose}
				class="flex h-6 w-6 items-center justify-center rounded text-[#787b86] transition-colors hover:bg-[#2a2e39] hover:text-white"
			>
				<svg
					width="14"
					height="14"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<path d="M4 4l8 8M12 4l-8 8" />
				</svg>
			</button>
		</header>

		<div class="space-y-4 p-4">
			<section aria-labelledby="settings-style-heading" class="space-y-3">
				<h3
					id="settings-style-heading"
					class="text-[11px] font-semibold tracking-wider text-[#787b86] uppercase"
				>
					Style
				</h3>

				<div class="grid grid-cols-[96px_1fr] items-center gap-x-3 gap-y-2.5">
					<label for="settings-border-color-input" class="text-[#d1d4dc]">Border</label>
					<div class="flex items-center gap-2">
						<input
							id="settings-border-color-input"
							type="color"
							data-testid="settings-border-color"
							aria-label="Border color"
							value={drawing.style.borderColor}
							oninput={handleBorderColorInput}
							onchange={handleBorderColorChange}
							class="h-6 w-6 shrink-0 cursor-pointer rounded border border-[#363a45] bg-transparent p-0"
						/>
						<input
							type="range"
							min="0"
							max="100"
							step="1"
							data-testid="settings-border-opacity"
							aria-label="Border opacity"
							value={borderOpacityPct}
							oninput={handleBorderOpacityInput}
							onchange={handleBorderOpacityChange}
							class="h-1.5 flex-1 cursor-pointer accent-[#2962ff]"
						/>
						<span
							class="w-9 text-right font-mono text-[11px] text-[#787b86]"
							data-testid="settings-border-opacity-value"
						>
							{borderOpacityPct}%
						</span>
					</div>

					<span class="text-[#d1d4dc]">Border width</span>
					<div class="flex items-center gap-1.5" role="group" aria-label="Border width">
						{#each BORDER_WIDTHS as width (width)}
							<button
								type="button"
								data-testid="settings-border-width-{width}"
								aria-pressed={drawing.style.borderWidth === width}
								onclick={() => handleBorderWidthSelect(width)}
								class="flex-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors {drawing
									.style.borderWidth === width
									? 'border-[#2962ff] bg-[#2962ff]/25 text-white'
									: 'border-[#363a45] bg-[#131722] text-[#787b86] hover:border-[#4b5162] hover:text-[#d1d4dc]'}"
							>
								{width}px
							</button>
						{/each}
					</div>

					<label for="settings-fill-color-input" class="text-[#d1d4dc]">Fill</label>
					<div class="flex items-center gap-2">
						<input
							id="settings-fill-color-input"
							type="color"
							data-testid="settings-fill-color"
							aria-label="Fill color"
							value={drawing.style.fillColor}
							oninput={handleFillColorInput}
							onchange={handleFillColorChange}
							class="h-6 w-6 shrink-0 cursor-pointer rounded border border-[#363a45] bg-transparent p-0"
						/>
						<input
							type="range"
							min="0"
							max="100"
							step="1"
							data-testid="settings-fill-opacity"
							aria-label="Fill opacity"
							value={fillOpacityPct}
							oninput={handleFillOpacityInput}
							onchange={handleFillOpacityChange}
							class="h-1.5 flex-1 cursor-pointer accent-[#2962ff]"
						/>
						<span
							class="w-9 text-right font-mono text-[11px] text-[#787b86]"
							data-testid="settings-fill-opacity-value"
						>
							{fillOpacityPct}%
						</span>
					</div>
				</div>
			</section>

			<hr class="border-[#2a2e39]" />

			<section aria-labelledby="settings-coordinates-heading" class="space-y-3">
				<div class="flex items-center justify-between">
					<h3
						id="settings-coordinates-heading"
						class="text-[11px] font-semibold tracking-wider text-[#787b86] uppercase"
					>
						Coordinates
					</h3>
					<span
						class="rounded border border-[#363a45] bg-[#131722] px-1.5 py-0.5 font-mono text-[10px] text-[#787b86]"
						data-testid="settings-timezone-badge"
					>
						{timezone === 'utc' ? 'UTC' : 'Local'}
					</span>
				</div>

				<form class="space-y-2.5" onsubmit={handleCoordinatesSubmit} novalidate>
					<div class="grid grid-cols-[72px_1fr] items-center gap-x-3 gap-y-2">
						<label for="settings-price-1-input" class="text-[#d1d4dc]">Price 1</label>
						<input
							id="settings-price-1-input"
							type="text"
							inputmode="decimal"
							data-testid="settings-price-1"
							aria-label="Price 1"
							bind:value={price1Input}
							class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 font-mono text-xs text-white focus:border-[#2962ff] focus:outline-none"
						/>

						<label for="settings-price-2-input" class="text-[#d1d4dc]">Price 2</label>
						<input
							id="settings-price-2-input"
							type="text"
							inputmode="decimal"
							data-testid="settings-price-2"
							aria-label="Price 2"
							bind:value={price2Input}
							class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 font-mono text-xs text-white focus:border-[#2962ff] focus:outline-none"
						/>

						<label for="settings-time-1-input" class="text-[#d1d4dc]">Time 1</label>
						<input
							id="settings-time-1-input"
							type="text"
							data-testid="settings-time-1"
							aria-label="Time 1"
							placeholder="YYYY-MM-DD HH:mm"
							bind:value={time1Input}
							class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 font-mono text-xs text-white focus:border-[#2962ff] focus:outline-none"
						/>

						<label for="settings-time-2-input" class="text-[#d1d4dc]">Time 2</label>
						<input
							id="settings-time-2-input"
							type="text"
							data-testid="settings-time-2"
							aria-label="Time 2"
							placeholder="YYYY-MM-DD HH:mm"
							bind:value={time2Input}
							class="w-full rounded border border-[#363a45] bg-[#131722] px-2 py-1 font-mono text-xs text-white focus:border-[#2962ff] focus:outline-none"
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
							data-testid="settings-apply-coordinates"
							class="rounded bg-[#2962ff] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1e53e5]"
						>
							Apply Coordinates
						</button>
					</div>
				</form>
			</section>
		</div>
	</div>
</div>

<style>
	.rectangle-settings-backdrop {
		position: absolute;
		inset: 0;
		z-index: 30;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: rgba(0, 0, 0, 0.5);
	}

	.rectangle-settings-modal {
		width: 100%;
		max-width: 380px;
	}
</style>
