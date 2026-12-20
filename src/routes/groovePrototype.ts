// Throwaway synthetic feed. Every skin sees the same sequence.
import { TIMEFRAME_SECONDS, type Instrument } from '#lib/types/market.ts';
import type { MarketDataTransport } from '#lib/market/session.ts';
import { cloneDesktopPreferences, DEFAULT_DESKTOP_PREFERENCES } from '#lib/preferences/desktop.ts';

export const skins = {
	A: ['#00edd5', '#ff237c', '#03040b', '#0d071a', '#d3a4ff', '#402a55'],
	B: ['#c5ff2c', '#ff6148', '#090e0c', '#0c1511', '#78fff1', '#354331'],
	C: ['#ffbd5b', '#ab89ff', '#221419', '#100e1d', '#ff785a', '#5a3746']
};

export function preferencesFor(key: keyof typeof skins) {
	const [bullish, bearish, gradientTopColor, gradientBottomColor, line, color] = skins[key];
	const preferences = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	const part = { enabled: true, bullish, bearish };
	preferences.chartAppearance = {
		background: {
			mode: 'gradient',
			solidColor: gradientTopColor,
			gradientTopColor,
			gradientBottomColor
		},
		grid: {
			mode: key === 'B' ? 'horizontal' : 'both',
			vertical: { color, opacity: 27 },
			horizontal: { color, opacity: 40 }
		},
		candles: {
			body: { ...part, enabled: key !== 'C' },
			wick: key === 'A' ? { enabled: true, bullish: '#57fff1', bearish: '#ff76a7' } : part,
			border: key === 'A' ? { enabled: true, bullish: '#9afff7', bearish: '#ff9cbe' } : part
		}
	};
	if (key === 'A') {
		preferences.indicatorPreferences.bollinger = {
			...preferences.indicatorPreferences.bollinger,
			enabled: true
		};
	}
	const rsi = preferences.indicatorPreferences.rsi;
	preferences.indicatorPreferences.rsi = {
		...rsi,
		enabled: true,
		appearance: {
			...rsi.appearance,
			line: { color: line, transparency: 0 },
			shade: { color: line, transparency: key === 'A' ? 97 : 94 },
			...(key === 'A'
				? {
						belowThreshold: { color: bullish, transparency: 0 },
						aboveThreshold: { color: bearish, transparency: 0 },
						lowerGuide: { color: bullish, transparency: 70 },
						upperGuide: { color: bearish, transparency: 70 },
						centerGuide: { color: line, transparency: 82 },
						divergence: { color: '#78baff', transparency: 0 },
						failureSwing: { color: '#ffbe73', transparency: 0 }
					}
				: {})
		}
	};
	preferences.rsiPaneHeight = 0.21;
	return preferences;
}

const instruments: Instrument[] = ['BTC', 'ETH', 'SOL'].map((base) => {
	const symbol = base + '/USD';
	return {
		id: 'KRAKEN:' + symbol,
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol,
		displayName: symbol,
		base,
		quote: 'USD',
		wireSymbol: symbol,
		priceDecimals: 2,
		volumeDecimals: 4
	};
});
export const transport: MarketDataTransport = {
	listInstruments: () => Promise.resolve({ instruments, stale: false, syncedAt: null }),
	loadCandles({ instrument, timeframe }) {
		const now = new Date();
		const scale = instrument.includes('BTC') ? 64000 : instrument.includes('ETH') ? 3200 : 150;
		let seed = scale + timeframe.charCodeAt(1);
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		let close = scale;
		const candles = Array.from({ length: 480 }, (_, i) => {
			const age = 479 - i;
			const step = timeframe === '1M' ? 1 : TIMEFRAME_SECONDS[timeframe];
			const offset = timeframe === '1W' ? 345600 : 0;
			const openTime =
				timeframe === '1M'
					? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - age, 1) / 1000
					: offset + (Math.floor((now.getTime() / 1000 - offset) / step) - age) * step;
			const open = close;
			close = open + scale * ((random() - 0.48) * 0.018 + 0.003 * Math.sin(i / 8));
			return {
				openTime,
				open,
				close,
				high: Math.max(open, close) + scale * random() * 0.006,
				low: Math.min(open, close) - scale * random() * 0.006,
				volume: 30 + random() ** 3 * 250 + (Math.abs(close - open) / scale) * 13000,
				isClosed: age !== 0
			};
		});
		return Promise.resolve({ instrument, timeframe, candles, stale: false });
	}
};
