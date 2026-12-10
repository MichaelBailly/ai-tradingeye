import {
	DEFAULT_RSI_THRESHOLDS,
	isValidRsiLength,
	isValidRsiThresholds,
	type RsiThresholds
} from '#lib/chart/rsi.ts';
import { isValidSwingStrength, isValidRsiPatternSpan } from '#lib/chart/rsiPatterns.ts';
import { DEFAULT_RSI_APPEARANCE, isValidRsiAppearance, type RsiAppearance } from './appearance';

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

export const DEFAULT_RSI_PATTERN_SETTINGS = {
	swingStrength: 1,
	maxPatternSpan: 60,
	divergenceEnabled: true,
	failureSwingsEnabled: true
};

/** Shared acceptance rules for applying and remembering the latest valid RSI settings. */
export function isValidAppliedRsiSettings(rsi: AppliedIndicatorSettings['rsi']): boolean {
	return (
		isValidRsiLength(rsi.length) &&
		(rsi.swingStrength === undefined || isValidSwingStrength(rsi.swingStrength)) &&
		(rsi.maxPatternSpan === undefined || isValidRsiPatternSpan(rsi.maxPatternSpan)) &&
		(rsi.divergenceEnabled === undefined || typeof rsi.divergenceEnabled === 'boolean') &&
		(rsi.failureSwingsEnabled === undefined || typeof rsi.failureSwingsEnabled === 'boolean') &&
		(rsi.thresholds === undefined || isValidRsiThresholds(rsi.thresholds)) &&
		(rsi.appearance === undefined || isValidRsiAppearance(rsi.appearance))
	);
}

export const DEFAULT_APPLIED_INDICATOR_SETTINGS: AppliedIndicatorSettings = {
	rsi: {
		enabled: false,
		length: 14,
		...DEFAULT_RSI_PATTERN_SETTINGS,
		thresholds: DEFAULT_RSI_THRESHOLDS,
		appearance: DEFAULT_RSI_APPEARANCE
	},
	bollinger: { enabled: false, length: 20, multiplier: 2 }
};
