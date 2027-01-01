import { normalizeRsiAppearance, RSI_APPEARANCE_ELEMENTS } from '#lib/indicators/appearance.ts';
import {
	DEFAULT_RSI_PATTERN_SETTINGS,
	isValidAppliedRsiSettings,
	type AppliedIndicatorSettings
} from '#lib/indicators/appliedSettings.ts';
import {
	calculateBollinger,
	isValidBollingerLength,
	isValidBollingerMultiplier,
	type BollingerSettings,
	type BollingerValue
} from '#lib/chart/bollinger.ts';
import { isGapCandle, type Candle } from '#lib/types/market.ts';
import { calculateRsi, DEFAULT_RSI_THRESHOLDS } from '#lib/chart/rsi.ts';
import {
	confirmedRsiTurningPoints,
	regularRsiDivergences,
	rsiFailureSwings,
	type RsiTurningPoint,
	type RsiDivergence,
	type RsiFailureSwing
} from '#lib/chart/rsiPatterns.ts';
import type { ChartRenderState, ViewportIndexSlice, PriceScaleMode } from '#lib/chart/types.ts';

/** Internal calculation, retained settings and invalidation owner behind ChartController. */
export class IndicatorStudyEngine {
	private candles: readonly Candle[] = [];
	private turns: RsiTurningPoint[] = [];
	private bollingerEnabled = false;
	private bollingerSettings: BollingerSettings = { length: 20, multiplier: 2 };
	private bollingerValues: (BollingerValue | null)[] = [];

	private rsiEnabled = false;
	private rsiLength = 14;
	private rsiThresholds = DEFAULT_RSI_THRESHOLDS;
	private rsiAppearance = normalizeRsiAppearance(undefined);
	private rsiSwingStrength = DEFAULT_RSI_PATTERN_SETTINGS.swingStrength;
	private rsiMaxPatternSpan = DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan;
	private divergenceEnabled = DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled;
	private failureSwingsEnabled = DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled;
	private rsiFailureSwings: RsiFailureSwing[] = [];
	private rsiDivergences: RsiDivergence[] = [];
	private rsiValues: (number | null)[] = [];

	applySettings({ rsi, bollinger }: AppliedIndicatorSettings): boolean {
		if (
			!isValidAppliedRsiSettings(rsi) ||
			!isValidBollingerLength(bollinger.length) ||
			!isValidBollingerMultiplier(bollinger.multiplier)
		)
			return false;

		const thresholds = rsi.thresholds ?? DEFAULT_RSI_THRESHOLDS;
		const thresholdsChanged =
			thresholds.lower !== this.rsiThresholds.lower ||
			thresholds.upper !== this.rsiThresholds.upper;
		const appearance = normalizeRsiAppearance(rsi.appearance);
		const appearanceChanged = RSI_APPEARANCE_ELEMENTS.some(
			(key) =>
				appearance[key].color !== this.rsiAppearance[key].color ||
				appearance[key].transparency !== this.rsiAppearance[key].transparency
		);
		const swingStrength = rsi.swingStrength ?? DEFAULT_RSI_PATTERN_SETTINGS.swingStrength;
		const maxPatternSpan = rsi.maxPatternSpan ?? DEFAULT_RSI_PATTERN_SETTINGS.maxPatternSpan;
		const divergenceEnabled =
			rsi.divergenceEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.divergenceEnabled;
		const failureSwingsEnabled =
			rsi.failureSwingsEnabled ?? DEFAULT_RSI_PATTERN_SETTINGS.failureSwingsEnabled;
		const swingStrengthChanged = swingStrength !== this.rsiSwingStrength;
		const patternsChanged = swingStrengthChanged || maxPatternSpan !== this.rsiMaxPatternSpan;
		const rsiLengthChanged = rsi.length !== this.rsiLength;
		const bandsChanged =
			bollinger.length !== this.bollingerSettings.length ||
			bollinger.multiplier !== this.bollingerSettings.multiplier;
		const rsiVisibilityChanged = rsi.enabled !== this.rsiEnabled;
		if (
			!thresholdsChanged &&
			!appearanceChanged &&
			!patternsChanged &&
			divergenceEnabled === this.divergenceEnabled &&
			failureSwingsEnabled === this.failureSwingsEnabled &&
			!rsiLengthChanged &&
			!bandsChanged &&
			!rsiVisibilityChanged &&
			bollinger.enabled === this.bollingerEnabled
		)
			return false;

		this.rsiThresholds = { ...thresholds };
		this.rsiAppearance = appearance;
		this.rsiEnabled = rsi.enabled;
		this.rsiLength = rsi.length;
		this.rsiSwingStrength = swingStrength;
		this.rsiMaxPatternSpan = maxPatternSpan;
		this.divergenceEnabled = divergenceEnabled;
		this.failureSwingsEnabled = failureSwingsEnabled;
		this.bollingerEnabled = bollinger.enabled;
		this.bollingerSettings = { length: bollinger.length, multiplier: bollinger.multiplier };
		if (rsiLengthChanged) this.rsiValues = calculateRsi(this.candles, this.rsiLength);
		if (rsiLengthChanged || swingStrengthChanged) this.recalculateTurningPoints();
		if (rsiLengthChanged || patternsChanged) this.recalculateDivergences();
		if (rsiLengthChanged || patternsChanged || thresholdsChanged) this.recalculateFailureSwings();
		if (bandsChanged)
			this.bollingerValues = calculateBollinger(this.candles, this.bollingerSettings);
		return true;
	}

	private recalculateTurningPoints(): void {
		this.turns = confirmedRsiTurningPoints(this.candles, this.rsiValues, this.rsiSwingStrength);
	}

	private recalculateDivergences(): void {
		this.rsiDivergences = regularRsiDivergences(this.candles, this.turns, this.rsiMaxPatternSpan);
	}

	private recalculateFailureSwings(): void {
		this.rsiFailureSwings = rsiFailureSwings(
			this.candles,
			this.rsiValues,
			this.turns,
			this.rsiThresholds,
			this.rsiMaxPatternSpan
		);
	}

	setCandles(candles: readonly Candle[]): void {
		this.candles = candles;
		this.rsiValues = calculateRsi(candles, this.rsiLength);
		this.recalculateTurningPoints();
		this.recalculateDivergences();
		this.recalculateFailureSwings();
		this.bollingerValues = calculateBollinger(candles, this.bollingerSettings);
	}

	get isRsiVisible(): boolean {
		return this.rsiEnabled;
	}

	get bollinger(): ChartRenderState['bollinger'] {
		return this.bollingerEnabled
			? { ...this.bollingerSettings, values: this.bollingerValues }
			: null;
	}

	get rsi(): ChartRenderState['rsi'] {
		return this.rsiEnabled
			? {
					thresholds: this.rsiThresholds,
					length: this.rsiLength,
					values: this.rsiValues,
					appearance: this.rsiAppearance,
					failureSwings: this.rsiFailureSwings,
					failureSwingsEnabled: this.failureSwingsEnabled,
					divergences: this.rsiDivergences,
					divergenceEnabled: this.divergenceEnabled
				}
			: null;
	}

	/** Visible study bounds, filtered for logarithmic Price Scales before auto-fit. */
	candlesWithVisibleBounds(range: ViewportIndexSlice, mode: PriceScaleMode): readonly Candle[] {
		if (!this.bollingerEnabled) return this.candles;
		return this.candles.map((candle, index) => {
			if (index < range.startIndex || index > range.endIndex || isGapCandle(candle)) return candle;
			const bands = this.bollingerValues[index];
			if (!bands) return candle;
			const prices = [candle.low, candle.high, bands.lower, bands.middle, bands.upper].filter(
				(price) => mode !== 'log' || price > 0
			);
			return { ...candle, low: Math.min(...prices), high: Math.max(...prices) };
		});
	}
}
