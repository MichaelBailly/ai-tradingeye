import type { ChartAppearance } from '#lib/chart/appearance.ts';
import type { RsiAppearance } from '#lib/indicators/appearance.ts';

export const NIGHT_DRIVE_CHART: ChartAppearance = {
	background: {
		mode: 'gradient',
		solidColor: '#03040b',
		gradientTopColor: '#03040b',
		gradientBottomColor: '#0d071a'
	},
	grid: {
		mode: 'both',
		vertical: { color: '#402a55', opacity: 27 },
		horizontal: { color: '#402a55', opacity: 40 }
	},
	candles: {
		body: { enabled: true, bullish: '#00edd5', bearish: '#ff237c' },
		wick: { enabled: true, bullish: '#57fff1', bearish: '#ff76a7' },
		border: { enabled: true, bullish: '#9afff7', bearish: '#ff9cbe' }
	}
};
export const NIGHT_DRIVE_RSI: RsiAppearance = {
	line: { color: '#d3a4ff', transparency: 0 },
	belowThreshold: { color: '#00edd5', transparency: 0 },
	aboveThreshold: { color: '#ff237c', transparency: 0 },
	shade: { color: '#d3a4ff', transparency: 97 },
	lowerGuide: { color: '#00edd5', transparency: 70 },
	upperGuide: { color: '#ff237c', transparency: 70 },
	centerGuide: { color: '#d3a4ff', transparency: 82 },
	divergence: { color: '#78baff', transparency: 0 },
	failureSwing: { color: '#ffbe73', transparency: 0 }
};
