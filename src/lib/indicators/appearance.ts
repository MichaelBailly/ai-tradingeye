/** Transparency is a percentage: 0 is fully visible; 100 is invisible. */
export interface IndicatorElementAppearance {
	readonly color: string;
	readonly transparency: number;
}

/** Each future highlight or pattern style can reuse IndicatorElementAppearance. */
export interface RsiAppearance {
	readonly line: IndicatorElementAppearance;
	readonly divergence: IndicatorElementAppearance;
	readonly failureSwing: IndicatorElementAppearance;
	readonly belowThreshold: IndicatorElementAppearance;
	readonly aboveThreshold: IndicatorElementAppearance;
	readonly shade: IndicatorElementAppearance;
	readonly lowerGuide: IndicatorElementAppearance;
	readonly centerGuide: IndicatorElementAppearance;
	readonly upperGuide: IndicatorElementAppearance;
}

export const DEFAULT_RSI_APPEARANCE: RsiAppearance = {
	line: { color: '#b39ddb', transparency: 0 },
	divergence: { color: '#2196ff', transparency: 0 },
	failureSwing: { color: '#2196ff', transparency: 0 },
	belowThreshold: { color: '#00b0ff', transparency: 0 },
	aboveThreshold: { color: '#00b0ff', transparency: 0 },
	shade: { color: '#7e57c2', transparency: 90 },
	lowerGuide: { color: '#2a2e39', transparency: 45 },
	centerGuide: { color: '#2a2e39', transparency: 45 },
	upperGuide: { color: '#2a2e39', transparency: 45 }
};

export const RSI_APPEARANCE_ELEMENTS = Object.keys(
	DEFAULT_RSI_APPEARANCE
) as (keyof RsiAppearance)[];

export function isValidAppearanceColor(value: unknown): value is string {
	return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export function isValidTransparency(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export function isValidElementAppearance(value: unknown): value is IndicatorElementAppearance {
	const candidate = record(value);
	return isValidAppearanceColor(candidate.color) && isValidTransparency(candidate.transparency);
}

export function isValidRsiAppearance(value: unknown): value is RsiAppearance {
	const candidate = record(value);
	return RSI_APPEARANCE_ELEMENTS.every((key) => isValidElementAppearance(candidate[key]));
}

/** Restore fields independently: an old or malformed field must not discard valid preferences. */
export function normalizeRsiAppearance(value: unknown): RsiAppearance {
	const candidate = record(value);
	const element = (key: keyof RsiAppearance): IndicatorElementAppearance => {
		const saved = record(candidate[key]);
		const fallback = DEFAULT_RSI_APPEARANCE[key];
		return {
			color: isValidAppearanceColor(saved.color) ? saved.color.toLowerCase() : fallback.color,
			transparency: isValidTransparency(saved.transparency)
				? saved.transparency
				: fallback.transparency
		};
	};
	return {
		line: element('line'),
		divergence: element('divergence'),
		failureSwing: element('failureSwing'),
		belowThreshold: element('belowThreshold'),
		aboveThreshold: element('aboveThreshold'),
		shade: element('shade'),
		lowerGuide: element('lowerGuide'),
		centerGuide: element('centerGuide'),
		upperGuide: element('upperGuide')
	};
}

export function appearanceColor({ color, transparency }: IndicatorElementAppearance): string {
	const channels = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
	return `rgba(${channels.join(', ')}, ${1 - transparency / 100})`;
}
