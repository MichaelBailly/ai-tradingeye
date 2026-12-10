import { DEFAULT_RSI_THRESHOLDS, type RsiThresholds } from '#lib/chart/rsi.ts';
import { DEFAULT_RSI_APPEARANCE, type RsiAppearance } from './appearance';

/** Applied calculation inputs, appearance and visibility; chart layout remains independently owned. */
export interface AppliedIndicatorSettings {
	readonly rsi: {
		readonly enabled: boolean;
		readonly length: number;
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
		thresholds: DEFAULT_RSI_THRESHOLDS,
		appearance: DEFAULT_RSI_APPEARANCE
	},
	bollinger: { enabled: false, length: 20, multiplier: 2 }
};
