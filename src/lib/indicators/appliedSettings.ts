import { DEFAULT_RSI_THRESHOLDS, type RsiThresholds } from '#lib/chart/rsi.ts';
import { DEFAULT_RSI_APPEARANCE, type RsiAppearance } from './appearance';

/** Applied calculation inputs, appearance and visibility; chart layout remains independently owned. */
export interface AppliedIndicatorSettings {
	readonly rsi: {
		readonly enabled: boolean;
		readonly length: number;
		readonly swingStrength?: number;
		readonly maxPatternSpan?: number;
		readonly divergenceEnabled?: boolean;
		readonly failureSwingsEnabled?: boolean;
		readonly thresholds?: RsiThresholds;
		readonly appearance?: RsiAppearance;
	};
	readonly bollinger: {
		readonly enabled: boolean;
		readonly length: number;
		readonly multiplier: number;
	};
}

export const DEFAULT_APPLIED_INDICATOR_SETTINGS: AppliedIndicatorSettings = {
	rsi: {
		enabled: false,
		length: 14,
		swingStrength: 1,
		maxPatternSpan: 60,
		divergenceEnabled: true,
		failureSwingsEnabled: true,
		thresholds: DEFAULT_RSI_THRESHOLDS,
		appearance: DEFAULT_RSI_APPEARANCE
	},
	bollinger: { enabled: false, length: 20, multiplier: 2 }
};
