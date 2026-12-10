/** Applied calculation inputs and visibility; chart layout remains independently owned. */
export interface AppliedIndicatorSettings {
	readonly rsi: { readonly enabled: boolean; readonly length: number };
	readonly bollinger: {
		readonly enabled: boolean;
		readonly length: number;
		readonly multiplier: number;
	};
}

export const DEFAULT_APPLIED_INDICATOR_SETTINGS: AppliedIndicatorSettings = {
	rsi: { enabled: false, length: 14 },
	bollinger: { enabled: false, length: 20, multiplier: 2 }
};
