import './layout.css';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { CHART_APPEARANCE_STORAGE_KEY } from '#lib/chart/appearance.ts';
import {
	configureSseDefaults,
	resetSseDefaults,
	type EventSourceFactory,
	type EventSourceLike
} from '#lib/live/sse.ts';
import type { Candle, Instrument } from '#lib/types/market.ts';
import Page from './+page.svelte';

// These component tests run without an initialized SvelteKit router. Exercise the
// URL helper's History API fallback without importing the router's global patches.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(() => Promise.reject(new Error('Router is not initialized')))
}));

class FakeBrowserEventSource implements EventSourceLike {
	readyState = 0;
	readonly url: string;

	constructor(url: string) {
		this.url = url;
	}

	close(): void {
		this.readyState = 3;
	}

	addEventListener(): void {}
	removeEventListener(): void {}
}

function createFakeSseFactory(): EventSourceFactory {
	return (url) => new FakeBrowserEventSource(url);
}

function makeCandles(stepSeconds = 86400, count = 40): Candle[] {
	const baseTime = 1704067200;
	return Array.from({ length: count }, (_, i) => {
		const base = 42000 + Math.sin(i / 4) * 400 + i * 15;
		return {
			openTime: baseTime + i * stepSeconds,
			open: base,
			high: base + 120,
			low: base - 120,
			close: base + 40,
			volume: 1000 + i * 10,
			isClosed: i < count - 1
		};
	});
}

const SAMPLE_INSTRUMENTS: Instrument[] = [
	{
		id: 'KRAKEN:BTC/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'BTC/USD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wireSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'KRAKEN:ETH/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'ETH/USD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wireSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	}
];

const nextPaint = () =>
	new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);

function sampleCanvasPixel(
	canvas: HTMLCanvasElement,
	cssX: number,
	cssY: number
): [number, number, number, number] {
	const dpr = Math.max(1, window.devicePixelRatio || 1);
	const ctx = canvas.getContext('2d')!;
	const data = ctx.getImageData(Math.round(cssX * dpr), Math.round(cssY * dpr), 1, 1).data;
	return [data[0], data[1], data[2], data[3]];
}

function setColorInput(input: HTMLInputElement, hex: string): void {
	input.value = hex;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setRangeInput(input: HTMLInputElement, value: number): void {
	input.value = String(value);
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('+page.svelte Chart Appearance', () => {
	const hosts: HTMLDivElement[] = [];
	const originalUrl = window.location.href;

	afterEach(() => {
		resetSseDefaults();
		localStorage.removeItem(CHART_APPEARANCE_STORAGE_KEY);
		localStorage.removeItem('tradingeye:rsi');
		localStorage.removeItem('tradingeye:bollinger');
		localStorage.removeItem('tradingeye:price-scale');
		localStorage.removeItem('tradingeye:rsi-pane-height');
		vi.restoreAllMocks();
		window.history.replaceState(window.history.state, '', originalUrl);
		while (hosts.length > 0) {
			hosts.pop()?.remove();
		}
	});

	async function mountPage(candles: Candle[] = makeCandles()) {
		configureSseDefaults({ eventSourceFactory: createFakeSseFactory() });
		const host = document.createElement('div');
		host.style.cssText = 'width:1000px;height:600px';
		document.body.appendChild(host);
		hosts.push(host);

		const rendered = await render(Page, {
			target: host,
			props: {
				data: {
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					priceDecimals: 1,
					candles,
					instruments: SAMPLE_INSTRUMENTS,
					instrumentsStale: false,
					drawings: [],
					stale: false,
					error: null
				},
				form: null,
				params: {}
			}
		});
		await nextPaint();
		return { host, rendered };
	}

	it('opens tabbed Chart Settings dialog from top header gear button, traps focus, suppresses chart shortcuts, and returns focus on Escape, backdrop click, and Done', async () => {
		const { host } = await mountPage();

		const gearBtn = host.querySelector<HTMLButtonElement>(
			'header [data-testid="chart-settings-btn"]'
		);
		expect(gearBtn).not.toBeNull();
		expect(gearBtn?.getAttribute('aria-haspopup')).toBe('dialog');

		gearBtn!.focus();
		gearBtn!.click();
		await nextPaint();

		const dialog = host.querySelector<HTMLElement>('[data-testid="chart-settings-modal"]');
		expect(dialog).not.toBeNull();
		expect(dialog?.getAttribute('role')).toBe('dialog');
		expect(dialog?.getAttribute('aria-modal')).toBe('true');
		expect(dialog?.getAttribute('data-suppress-chart-shortcuts')).toBe('true');

		// Verify Canvas and Candles tabs exist and switch cleanly
		const canvasTab = host.querySelector<HTMLButtonElement>('[role="tab"][id$="-tab-canvas"]');
		const candlesTab = host.querySelector<HTMLButtonElement>('[role="tab"][id$="-tab-candles"]');
		expect(canvasTab).not.toBeNull();
		expect(candlesTab).not.toBeNull();
		expect(canvasTab?.getAttribute('aria-selected')).toBe('true');

		candlesTab!.focus();
		await userEvent.click(candlesTab!);
		await nextPaint();
		expect(candlesTab?.getAttribute('aria-selected')).toBe('true');
		expect(canvasTab?.getAttribute('aria-selected')).toBe('false');

		await userEvent.click(canvasTab!);
		await nextPaint();
		expect(canvasTab?.getAttribute('aria-selected')).toBe('true');

		// Focus stays trapped inside the dialog across Tab cycling
		expect(dialog?.contains(document.activeElement)).toBe(true);
		for (let i = 0; i < 12; i++) {
			await userEvent.keyboard('{Tab}');
			expect(dialog?.contains(document.activeElement)).toBe(true);
		}

		// Escape closes dialog and restores focus to opener
		await userEvent.keyboard('{Escape}');
		await nextPaint();
		expect(host.querySelector('[data-testid="chart-settings-modal"]')).toBeNull();
		expect(document.activeElement).toBe(gearBtn);

		// Re-open and close via backdrop click
		gearBtn!.click();
		await nextPaint();
		const backdrop = host.querySelector('[data-testid="chart-settings-backdrop"]') as HTMLElement;
		backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		await nextPaint();
		expect(host.querySelector('[data-testid="chart-settings-modal"]')).toBeNull();
		expect(document.activeElement).toBe(gearBtn);

		// Re-open and close via Done button
		gearBtn!.click();
		await nextPaint();
		await page.getByRole('button', { name: 'Done' }).click();
		await nextPaint();
		expect(host.querySelector('[data-testid="chart-settings-modal"]')).toBeNull();
		expect(document.activeElement).toBe(gearBtn);
	});

	it('renders solid and continuous vertical gradient backgrounds live across main plot, RSI Pane, Price Scale gutter, and Time Scale gutter while preserving mode colors independently', async () => {
		localStorage.setItem('tradingeye:rsi', JSON.stringify({ enabled: true, length: 14 }));
		const { host } = await mountPage();

		const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
		const rect = canvas.getBoundingClientRect();
		expect(rect.width).toBeGreaterThan(200);
		expect(rect.height).toBeGreaterThan(200);

		const gearBtn = host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();

		// Default Solid mode with #131722
		const solidInput = host.querySelector(
			'[data-testid="chart-bg-solid-color"]'
		) as HTMLInputElement;
		expect(solidInput).not.toBeNull();
		expect(solidInput.value).toBe('#131722');
		expect(host.querySelector('[data-testid="chart-bg-gradient-top"]')).toBeNull();

		// Change Solid color to #224466 (rgb(34, 68, 102))
		setColorInput(solidInput, '#224466');
		await nextPaint();

		// Main plot top-left, Price Scale right gutter, RSI Pane top-left, Time Scale bottom-left
		const mainPlotPixel = sampleCanvasPixel(canvas, 12, 12);
		const priceGutterPixel = sampleCanvasPixel(canvas, rect.width - 8, 12);
		const rsiPanePixel = sampleCanvasPixel(canvas, 12, rect.height - 40);
		const timeGutterPixel = sampleCanvasPixel(canvas, 12, rect.height - 6);

		expect(mainPlotPixel.slice(0, 3)).toEqual([34, 68, 102]);
		expect(priceGutterPixel.slice(0, 3)).toEqual([34, 68, 102]);
		expect(rsiPanePixel.slice(0, 3)).toEqual([34, 68, 102]);
		expect(timeGutterPixel.slice(0, 3)).toEqual([34, 68, 102]);

		// Switch to Vertical gradient mode
		const gradientModeBtn = host.querySelector(
			'[data-testid="chart-bg-mode-gradient"]'
		) as HTMLButtonElement;
		gradientModeBtn.click();
		await nextPaint();

		expect(host.querySelector('[data-testid="chart-bg-solid-color"]')).toBeNull();
		const topInput = host.querySelector(
			'[data-testid="chart-bg-gradient-top"]'
		) as HTMLInputElement;
		const bottomInput = host.querySelector(
			'[data-testid="chart-bg-gradient-bottom"]'
		) as HTMLInputElement;
		expect(topInput).not.toBeNull();
		expect(bottomInput).not.toBeNull();

		// Top = #102080 (16, 32, 128), Bottom = #802010 (128, 32, 16)
		setColorInput(topInput, '#102080');
		setColorInput(bottomInput, '#802010');
		await nextPaint();

		const gradTopPlot = sampleCanvasPixel(canvas, 12, 6);
		const gradTopGutter = sampleCanvasPixel(canvas, rect.width - 8, 6);
		const gradMidGutter = sampleCanvasPixel(canvas, rect.width - 8, rect.height * 0.5);
		const gradRsiGutter = sampleCanvasPixel(canvas, rect.width - 8, rect.height - 45);
		const gradBottomTime = sampleCanvasPixel(canvas, 12, rect.height - 4);

		// Top plot and top price gutter match closely (continuous across gutter)
		expect(gradTopPlot[2]).toBeGreaterThan(110);
		expect(gradTopPlot[0]).toBeLessThan(30);
		expect(Math.abs(gradTopPlot[0] - gradTopGutter[0])).toBeLessThanOrEqual(2);
		expect(Math.abs(gradTopPlot[2] - gradTopGutter[2])).toBeLessThanOrEqual(2);

		// Monotonic continuous transition from top -> middle -> RSI pane -> time scale gutter
		expect(gradMidGutter[0]).toBeGreaterThan(gradTopGutter[0] + 20);
		expect(gradRsiGutter[0]).toBeGreaterThan(gradMidGutter[0] + 20);
		expect(gradBottomTime[0]).toBeGreaterThan(110);
		expect(gradBottomTime[2]).toBeLessThan(30);

		// Switch back to Solid: solid color is preserved and applied live
		const solidModeBtn = host.querySelector(
			'[data-testid="chart-bg-mode-solid"]'
		) as HTMLButtonElement;
		solidModeBtn.click();
		await nextPaint();
		const restoredSolidInput = host.querySelector(
			'[data-testid="chart-bg-solid-color"]'
		) as HTMLInputElement;
		expect(restoredSolidInput.value).toBe('#224466');
		expect(sampleCanvasPixel(canvas, 12, 12).slice(0, 3)).toEqual([34, 68, 102]);

		// Switch back to Gradient: top/bottom colors are preserved
		gradientModeBtn.click();
		await nextPaint();
		expect(
			(host.querySelector('[data-testid="chart-bg-gradient-top"]') as HTMLInputElement).value
		).toBe('#102080');
		expect(
			(host.querySelector('[data-testid="chart-bg-gradient-bottom"]') as HTMLInputElement).value
		).toBe('#802010');
	});

	it('updates Auto/Log corner box to effective bottom background color and tints OHLCV legend to effective top background color while leaving outer chrome unchanged', async () => {
		const { host } = await mountPage();

		const cornerBox = host.querySelector('[aria-label="Price Scale controls"]') as HTMLElement;
		const legend = host.querySelector('[data-testid="ohlcv-legend"]') as HTMLElement;
		const appRoot = host.firstElementChild as HTMLElement;

		const gearBtn = host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();

		// Solid mode -> #224466
		const solidInput = host.querySelector(
			'[data-testid="chart-bg-solid-color"]'
		) as HTMLInputElement;
		setColorInput(solidInput, '#224466');
		await nextPaint();

		expect(getComputedStyle(cornerBox).backgroundColor).toBe('rgb(34, 68, 102)');
		expect(getComputedStyle(legend).backgroundColor).toBe('rgba(34, 68, 102, 0.75)');
		expect(getComputedStyle(appRoot).backgroundColor).toBe('rgb(19, 23, 34)');

		// Vertical gradient mode -> top #102080, bottom #802010
		const gradientModeBtn = host.querySelector(
			'[data-testid="chart-bg-mode-gradient"]'
		) as HTMLButtonElement;
		gradientModeBtn.click();
		await nextPaint();

		const topInput = host.querySelector(
			'[data-testid="chart-bg-gradient-top"]'
		) as HTMLInputElement;
		const bottomInput = host.querySelector(
			'[data-testid="chart-bg-gradient-bottom"]'
		) as HTMLInputElement;
		setColorInput(topInput, '#102080');
		setColorInput(bottomInput, '#802010');
		await nextPaint();

		expect(getComputedStyle(cornerBox).backgroundColor).toBe('rgb(128, 32, 16)');
		expect(getComputedStyle(legend).backgroundColor).toBe('rgba(16, 32, 128, 0.75)');
		expect(getComputedStyle(appRoot).backgroundColor).toBe('rgb(19, 23, 34)');
	});

	it('persists Chart Appearance across Pair/Timeframe switches and page reloads, and resets immediately via Reset defaults', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.startsWith('/api/candles')) {
					const parsed = new URL(url, window.location.origin);
					const tf = (parsed.searchParams.get('tf') ?? '1D') as '1H' | '4H' | '1D' | '1W' | '1M';
					const instrument = (parsed.searchParams.get('instrument') ?? 'KRAKEN:BTC-USD').replace(
						'-',
						'/'
					);
					return Promise.resolve(
						new Response(
							JSON.stringify({
								instrument,
								timeframe: tf,
								candles: makeCandles(3600, 30),
								stale: false
							}),
							{ status: 200, headers: { 'Content-Type': 'application/json' } }
						)
					);
				}
				if (url.startsWith('/api/drawings')) {
					return Promise.resolve(
						new Response(JSON.stringify({ drawings: [] }), {
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						})
					);
				}
				return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
			})
		);

		const first = await mountPage();
		const gearBtn = first.host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();

		const solidInput = first.host.querySelector(
			'[data-testid="chart-bg-solid-color"]'
		) as HTMLInputElement;
		setColorInput(solidInput, '#1b2c3d');
		await nextPaint();

		// Also customize Candle Body bullish color on Candles tab
		const candlesTab = first.host.querySelector<HTMLButtonElement>(
			'[role="tab"][id$="-tab-candles"]'
		)!;
		await userEvent.click(candlesTab);
		await nextPaint();
		const bodyBullish = first.host.querySelector<HTMLInputElement>(
			'[data-testid="candle-body-bullish"]'
		)!;
		setColorInput(bodyBullish, '#14b8a6');
		await nextPaint();

		// Close dialog
		await page.getByRole('button', { name: 'Done' }).click();
		await nextPaint();

		// Switch Timeframe to 4H
		const tf4h = first.host.querySelector<HTMLButtonElement>('header button[data-timeframe="4H"]');
		if (tf4h) {
			tf4h.click();
		} else {
			await page.getByRole('button', { name: '4H', exact: true }).click();
		}
		await nextPaint();
		await nextPaint();

		const canvasAfterTf = first.host.querySelector(
			'[data-testid="candlestick-canvas"]'
		) as HTMLCanvasElement;
		expect(sampleCanvasPixel(canvasAfterTf, 12, 12).slice(0, 3)).toEqual([27, 44, 61]);

		// Switch Pair to ETH/USD
		await page.getByRole('button', { name: /BTC\/USD/ }).click();
		await nextPaint();
		await page.getByRole('option', { name: /ETH\/USD/ }).click();
		await nextPaint();
		await nextPaint();

		const canvasAfterPair = first.host.querySelector(
			'[data-testid="candlestick-canvas"]'
		) as HTMLCanvasElement;
		expect(sampleCanvasPixel(canvasAfterPair, 12, 12).slice(0, 3)).toEqual([27, 44, 61]);

		// Simulate full page reload by unmounting and mounting fresh instance
		await first.rendered.unmount();
		first.host.remove();
		hosts.pop();

		const second = await mountPage();
		const reloadedCanvas = second.host.querySelector(
			'[data-testid="candlestick-canvas"]'
		) as HTMLCanvasElement;
		expect(sampleCanvasPixel(reloadedCanvas, 12, 12).slice(0, 3)).toEqual([27, 44, 61]);
		expect(
			getComputedStyle(second.host.querySelector('[data-testid="legend-close"]') as HTMLElement)
				.color
		).toBe('rgb(20, 184, 166)');

		// Open Chart Settings and click Reset defaults
		const reloadedGear = second.host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		reloadedGear.click();
		await nextPaint();
		expect(
			(second.host.querySelector('[data-testid="chart-bg-solid-color"]') as HTMLInputElement).value
		).toBe('#1b2c3d');

		await page.getByRole('button', { name: 'Reset defaults' }).click();
		await nextPaint();

		expect(
			(second.host.querySelector('[data-testid="chart-bg-solid-color"]') as HTMLInputElement).value
		).toBe('#131722');
		expect(sampleCanvasPixel(reloadedCanvas, 12, 12).slice(0, 3)).toEqual([19, 23, 34]);
		expect(JSON.parse(localStorage.getItem(CHART_APPEARANCE_STORAGE_KEY)!)).toMatchObject({
			background: {
				mode: 'solid',
				solidColor: '#131722'
			}
		});
	});

	it('renders independent Candle Body, Border, and split Wick colors, hollow interiors when Body is off, synchronized volume, and auto-contrast last-price badge', async () => {
		const candles: Candle[] = [
			{
				openTime: 1704067200,
				open: 100,
				high: 135,
				low: 80,
				close: 120,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 125,
				high: 140,
				low: 85,
				close: 95,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704240000,
				open: 110,
				high: 130,
				low: 90,
				close: 110,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704326400,
				open: 105,
				high: 138,
				low: 88,
				close: 128,
				volume: 500,
				isClosed: false
			}
		];

		localStorage.setItem(
			CHART_APPEARANCE_STORAGE_KEY,
			JSON.stringify({
				background: { mode: 'solid', solidColor: '#131722' },
				candles: {
					body: { enabled: false, bullish: '#00ff88', bearish: '#ff00aa' },
					border: { enabled: true, bullish: '#0066ff', bearish: '#ff8800' },
					wick: { enabled: true, bullish: '#00ffff', bearish: '#ffff00' }
				}
			})
		);

		const { host } = await mountPage(candles);
		const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
		const ctx = canvas.getContext('2d')!;
		const rect = canvas.getBoundingClientRect();
		const dpr = Math.max(1, window.devicePixelRatio || 1);
		const plotW = Math.floor((rect.width - 72) * dpr);
		const plotH = Math.floor((rect.height - 28) * dpr);
		const upperPlotH = Math.floor(plotH * 0.78);
		const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

		const matchesRgb = (
			px: number,
			py: number,
			target: [number, number, number],
			tol = 12
		): boolean => {
			const idx = (py * canvas.width + px) * 4;
			return (
				Math.abs(img[idx] - target[0]) <= tol &&
				Math.abs(img[idx + 1] - target[1]) <= tol &&
				Math.abs(img[idx + 2] - target[2]) <= tol
			);
		};

		let bodyFillCount = 0;
		let bullishBorderCount = 0;
		let bearishBorderCount = 0;
		let bullishWickCount = 0;
		let bearishWickCount = 0;
		let minBullBorderX = Infinity;
		let maxBullBorderX = -Infinity;
		let minBullBorderY = Infinity;
		let maxBullBorderY = -Infinity;

		for (let y = 0; y < upperPlotH; y++) {
			for (let x = 0; x < plotW; x++) {
				if (matchesRgb(x, y, [0, 255, 136]) || matchesRgb(x, y, [255, 0, 170])) {
					bodyFillCount++;
				}
				if (matchesRgb(x, y, [0, 102, 255])) {
					bullishBorderCount++;
					if (x < minBullBorderX) minBullBorderX = x;
					if (x > maxBullBorderX) maxBullBorderX = x;
					if (y < minBullBorderY) minBullBorderY = y;
					if (y > maxBullBorderY) maxBullBorderY = y;
				}
				if (matchesRgb(x, y, [255, 136, 0])) bearishBorderCount++;
				if (matchesRgb(x, y, [0, 255, 255])) bullishWickCount++;
				if (matchesRgb(x, y, [255, 255, 0])) bearishWickCount++;
			}
		}

		// Body is disabled, so no solid body fill in the candle region (ignore dashed last-price line)
		expect(bullishBorderCount).toBeGreaterThan(20);
		expect(bearishBorderCount).toBeGreaterThan(20);
		expect(bullishWickCount).toBeGreaterThan(10);
		expect(bearishWickCount).toBeGreaterThan(10);
		// Hollow interior of the rightmost bullish candle border must be pure background (#131722), not wick or body
		const rightCandleMidX = Math.round(maxBullBorderX - 4 * dpr);
		const rightCandleMidY = Math.round((minBullBorderY + maxBullBorderY) / 2);
		expect(matchesRgb(rightCandleMidX, rightCandleMidY, [19, 23, 34], 4)).toBe(true);
		// Volume bar in bottom 18% band still uses configured bullish body color at 32% opacity over #131722:
		// R: 19*0.68 = 13, G: 23*0.68 + 255*0.32 = 97, B: 34*0.68 + 136*0.32 = 67
		let volumeBullishPixels = 0;
		for (let y = Math.floor(plotH * 0.86); y < plotH - 2; y++) {
			for (let x = 0; x < plotW; x++) {
				if (matchesRgb(x, y, [13, 97, 67], 10)) volumeBullishPixels++;
			}
		}
		expect(volumeBullishPixels).toBeGreaterThan(20);
		expect(bodyFillCount).toBeLessThan(plotW); // only the 1px dashed last-price line if present

		// Last-price badge in right Price Scale gutter uses bullish body color (#00ff88) with dark ink (#131722)
		let badgeBgPixels = 0;
		let badgeDarkInkPixels = 0;
		for (let y = 0; y < plotH; y++) {
			for (let x = plotW + 2; x < canvas.width - 2; x++) {
				if (matchesRgb(x, y, [0, 255, 136], 10)) badgeBgPixels++;
			}
		}
		expect(badgeBgPixels).toBeGreaterThan(100);
		// Inside the badge region, dark ink text pixels should appear (luminance > 0.4 -> #131722)
		for (let y = 0; y < plotH; y++) {
			let rowHasBadgeBg = false;
			for (let x = plotW + 2; x < canvas.width - 2; x++) {
				if (matchesRgb(x, y, [0, 255, 136], 10)) {
					rowHasBadgeBg = true;
					break;
				}
			}
			if (!rowHasBadgeBg) continue;
			for (let x = plotW + 4; x < canvas.width - 4; x++) {
				const idx = (y * canvas.width + x) * 4;
				// Dark ink blended on #00ff88 has green < 140 and red < 60
				if (img[idx] < 60 && img[idx + 1] < 140 && img[idx + 2] < 90) {
					badgeDarkInkPixels++;
				}
			}
		}
		expect(badgeDarkInkPixels).toBeGreaterThan(10);

		// OHLCV legend bullish values follow configured Body bullish color even when Body toggle is off
		for (const testId of [
			'legend-open',
			'legend-high',
			'legend-low',
			'legend-close',
			'legend-change'
		]) {
			const el = host.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
			expect(getComputedStyle(el).color).toBe('rgb(0, 255, 136)');
		}
	});

	it('lets traders toggle and color Body, Border, and Wick live from the Candles tab, dims disabled pickers while retaining colors, and resets together with Canvas', async () => {
		const candles: Candle[] = [
			{
				openTime: 1704067200,
				open: 100,
				high: 135,
				low: 80,
				close: 120,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 125,
				high: 140,
				low: 85,
				close: 95,
				volume: 500,
				isClosed: false
			}
		];

		const { host } = await mountPage(candles);
		const gearBtn = host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();

		// Switch to Candles tab
		const candlesTab = host.querySelector<HTMLButtonElement>('[role="tab"][id$="-tab-candles"]')!;
		await userEvent.click(candlesTab);
		await nextPaint();

		for (const part of ['body', 'border', 'wick'] as const) {
			const toggle = host.querySelector<HTMLInputElement>(`[data-testid="candle-${part}-enabled"]`);
			const bullish = host.querySelector<HTMLInputElement>(
				`[data-testid="candle-${part}-bullish"]`
			);
			const bearish = host.querySelector<HTMLInputElement>(
				`[data-testid="candle-${part}-bearish"]`
			);
			expect(toggle?.checked).toBe(true);
			expect(bullish?.value).toBe('#26a69a');
			expect(bearish?.value).toBe('#ef5350');
			expect(bullish?.disabled).toBe(false);
			expect(bearish?.disabled).toBe(false);
		}

		// Customize colors
		const bodyBullish = host.querySelector<HTMLInputElement>(
			'[data-testid="candle-body-bullish"]'
		)!;
		const bodyBearish = host.querySelector<HTMLInputElement>(
			'[data-testid="candle-body-bearish"]'
		)!;
		const borderBearish = host.querySelector<HTMLInputElement>(
			'[data-testid="candle-border-bearish"]'
		)!;
		const wickBearish = host.querySelector<HTMLInputElement>(
			'[data-testid="candle-wick-bearish"]'
		)!;
		setColorInput(bodyBullish, '#10b981');
		setColorInput(bodyBearish, '#facc15');
		setColorInput(borderBearish, '#3b82f6');
		setColorInput(wickBearish, '#ec4899');
		await nextPaint();

		// Last candle is bearish, so OHLCV legend follows configured bearish Body color (#facc15 -> rgb(250, 204, 21))
		const legendClose = host.querySelector('[data-testid="legend-close"]') as HTMLElement;
		expect(getComputedStyle(legendClose).color).toBe('rgb(250, 204, 21)');

		// Uncheck all three toggles: pickers become disabled while retaining saved values
		for (const part of ['body', 'border', 'wick'] as const) {
			const toggle = host.querySelector<HTMLInputElement>(
				`[data-testid="candle-${part}-enabled"]`
			)!;
			await userEvent.click(toggle);
			await nextPaint();
			expect(toggle.checked).toBe(false);
			expect(
				host.querySelector<HTMLInputElement>(`[data-testid="candle-${part}-bullish"]`)?.disabled
			).toBe(true);
			expect(
				host.querySelector<HTMLInputElement>(`[data-testid="candle-${part}-bearish"]`)?.disabled
			).toBe(true);
		}

		// Even with Body disabled, OHLCV legend keeps configured bearish Body color
		expect(getComputedStyle(legendClose).color).toBe('rgb(250, 204, 21)');

		// Re-enable Body: saved colors are preserved
		const bodyToggle = host.querySelector<HTMLInputElement>('[data-testid="candle-body-enabled"]')!;
		await userEvent.click(bodyToggle);
		await nextPaint();
		expect(bodyBullish.disabled).toBe(false);
		expect(bodyBullish.value).toBe('#10b981');
		expect(bodyBearish.value).toBe('#facc15');

		// Reset defaults restores both Candles and Canvas settings together
		await page.getByRole('button', { name: 'Reset defaults' }).click();
		await nextPaint();
		expect(bodyBullish.value).toBe('#26a69a');
		expect(bodyBearish.value).toBe('#ef5350');
		expect(
			host.querySelector<HTMLInputElement>('[data-testid="candle-border-enabled"]')?.checked
		).toBe(true);
		expect(
			host.querySelector<HTMLInputElement>('[data-testid="candle-wick-enabled"]')?.checked
		).toBe(true);
		expect(getComputedStyle(legendClose).color).toBe('rgb(239, 83, 80)');
	});

	it('skips inner 1px border over filled Body when zoomed out below 3px bodyWidth, but keeps Border visible when Body is disabled', async () => {
		const denseCandles: Candle[] = Array.from({ length: 450 }, (_, i) => {
			const base = 100 + (i % 10);
			return {
				openTime: 1704067200 + i * 3600,
				open: base,
				high: base + 12,
				low: base - 12,
				close: base + 8,
				volume: 100,
				isClosed: i < 449
			};
		});

		localStorage.setItem(
			CHART_APPEARANCE_STORAGE_KEY,
			JSON.stringify({
				background: { mode: 'solid', solidColor: '#131722' },
				candles: {
					body: { enabled: true, bullish: '#00ff00', bearish: '#ff00ff' },
					border: { enabled: true, bullish: '#0000ff', bearish: '#ff8800' },
					wick: { enabled: false, bullish: '#00ffff', bearish: '#ffff00' }
				}
			})
		);

		const { host } = await mountPage(denseCandles);
		const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
		const rect = canvas.getBoundingClientRect();

		// Zoom far out via wheel events so candleStep drops below 4px (bodyWidth < 3px)
		for (let i = 0; i < 12; i++) {
			canvas.dispatchEvent(
				new WheelEvent('wheel', {
					deltaY: 600,
					clientX: rect.left + rect.width * 0.5,
					clientY: rect.top + rect.height * 0.5,
					bubbles: true,
					cancelable: true
				})
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 350));
		await nextPaint();

		const countPlotColor = (target: [number, number, number]): number => {
			const ctx = canvas.getContext('2d')!;
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			const plotW = Math.floor((rect.width - 72) * dpr);
			const upperPlotH = Math.floor((rect.height - 28) * 0.78 * dpr);
			const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
			let count = 0;
			for (let y = 0; y < upperPlotH; y++) {
				for (let x = 0; x < plotW; x++) {
					const idx = (y * canvas.width + x) * 4;
					if (
						Math.abs(img[idx] - target[0]) <= 12 &&
						Math.abs(img[idx + 1] - target[1]) <= 12 &&
						Math.abs(img[idx + 2] - target[2]) <= 12
					) {
						count++;
					}
				}
			}
			return count;
		};

		// With Body and Border both enabled at bodyWidth < 3px, Body renders and inner Border steps aside
		expect(countPlotColor([0, 255, 0])).toBeGreaterThan(200);
		expect(countPlotColor([0, 0, 255])).toBe(0);

		// Open Chart Settings -> Candles tab and disable Body: Border now renders so narrow candles stay visible
		const gearBtn = host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();
		const candlesTab = host.querySelector<HTMLButtonElement>('[role="tab"][id$="-tab-candles"]')!;
		await userEvent.click(candlesTab);
		await nextPaint();
		const bodyToggle = host.querySelector<HTMLInputElement>('[data-testid="candle-body-enabled"]')!;
		await userEvent.click(bodyToggle);
		await nextPaint();

		expect(countPlotColor([0, 0, 255])).toBeGreaterThan(200);
	});

	it('colors flat/doji Candles and Forming Candles with bullish colors and switches last-price badge text to light ink on dark custom colors', async () => {
		const dojiCandles: Candle[] = [
			{
				openTime: 1704067200,
				open: 100,
				high: 120,
				low: 80,
				close: 100,
				volume: 500,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 100,
				high: 120,
				low: 80,
				close: 100,
				volume: 500,
				isClosed: false
			}
		];

		localStorage.setItem(
			CHART_APPEARANCE_STORAGE_KEY,
			JSON.stringify({
				background: { mode: 'solid', solidColor: '#131722' },
				candles: {
					body: { enabled: true, bullish: '#1d4ed8', bearish: '#ff00aa' },
					border: { enabled: true, bullish: '#1d4ed8', bearish: '#ff8800' },
					wick: { enabled: true, bullish: '#00ffff', bearish: '#ffff00' }
				}
			})
		);

		const { host } = await mountPage(dojiCandles);
		const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
		const ctx = canvas.getContext('2d')!;
		const rect = canvas.getBoundingClientRect();
		const dpr = Math.max(1, window.devicePixelRatio || 1);
		const plotW = Math.floor((rect.width - 72) * dpr);
		const plotH = Math.floor((rect.height - 28) * dpr);
		const upperPlotH = Math.floor(plotH * 0.78);
		const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

		let bullishPixels = 0;
		let bearishPixels = 0;
		for (let y = 0; y < upperPlotH; y++) {
			for (let x = 0; x < plotW; x++) {
				const idx = (y * canvas.width + x) * 4;
				// Bullish body/border (#1d4ed8 = 29, 78, 216) or bullish wick (#00ffff = 0, 255, 255)
				if (
					(Math.abs(img[idx] - 29) <= 12 &&
						Math.abs(img[idx + 1] - 78) <= 12 &&
						Math.abs(img[idx + 2] - 216) <= 12) ||
					(Math.abs(img[idx] - 0) <= 12 &&
						Math.abs(img[idx + 1] - 255) <= 12 &&
						Math.abs(img[idx + 2] - 255) <= 12)
				) {
					bullishPixels++;
				}
				// Bearish body/border/wick must not appear on flat/doji candles
				if (
					(Math.abs(img[idx] - 255) <= 12 &&
						Math.abs(img[idx + 1] - 0) <= 12 &&
						Math.abs(img[idx + 2] - 170) <= 12) ||
					(Math.abs(img[idx] - 255) <= 12 &&
						Math.abs(img[idx + 1] - 255) <= 12 &&
						Math.abs(img[idx + 2] - 0) <= 12)
				) {
					bearishPixels++;
				}
			}
		}
		expect(bullishPixels).toBeGreaterThan(20);
		expect(bearishPixels).toBe(0);

		// Last-price badge with dark blue #1d4ed8 background uses light/white ink text pixels
		let lightInkPixels = 0;
		for (let y = 0; y < plotH; y++) {
			let rowHasBadgeBg = false;
			for (let x = plotW + 2; x < canvas.width - 2; x++) {
				const idx = (y * canvas.width + x) * 4;
				if (
					Math.abs(img[idx] - 29) <= 12 &&
					Math.abs(img[idx + 1] - 78) <= 12 &&
					Math.abs(img[idx + 2] - 216) <= 12
				) {
					rowHasBadgeBg = true;
					break;
				}
			}
			if (!rowHasBadgeBg) continue;
			for (let x = plotW + 4; x < canvas.width - 4; x++) {
				const idx = (y * canvas.width + x) * 4;
				if (img[idx] > 180 && img[idx + 1] > 180 && img[idx + 2] > 200) {
					lightInkPixels++;
				}
			}
		}
		expect(lightInkPixels).toBeGreaterThan(10);

		// OHLCV legend for flat/doji candle uses bullish body color (#1d4ed8 -> rgb(29, 78, 216))
		const legendClose = host.querySelector('[data-testid="legend-close"]') as HTMLElement;
		expect(getComputedStyle(legendClose).color).toBe('rgb(29, 78, 216)');
	});

	it('customizes grid visibility mode, independent vertical/horizontal colors and opacities across main plot and RSI Pane, dims excluded controls while retaining values, persists across reloads, and resets', async () => {
		localStorage.setItem('tradingeye:rsi', JSON.stringify({ enabled: true, length: 14 }));
		const first = await mountPage();

		const canvas = first.host.querySelector(
			'[data-testid="candlestick-canvas"]'
		) as HTMLCanvasElement;
		const rect = canvas.getBoundingClientRect();

		const gearBtn = first.host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		gearBtn.click();
		await nextPaint();

		// Use black background so grid line pixels are unambiguous
		const solidBg = first.host.querySelector(
			'[data-testid="chart-bg-solid-color"]'
		) as HTMLInputElement;
		setColorInput(solidBg, '#000000');

		// Verify default grid controls
		const modeBoth = first.host.querySelector(
			'[data-testid="chart-grid-mode-both"]'
		) as HTMLButtonElement;
		const modeVertical = first.host.querySelector(
			'[data-testid="chart-grid-mode-vertical"]'
		) as HTMLButtonElement;
		const modeHorizontal = first.host.querySelector(
			'[data-testid="chart-grid-mode-horizontal"]'
		) as HTMLButtonElement;
		const modeNone = first.host.querySelector(
			'[data-testid="chart-grid-mode-none"]'
		) as HTMLButtonElement;

		expect(modeBoth?.getAttribute('aria-pressed')).toBe('true');
		expect(modeVertical).not.toBeNull();
		expect(modeHorizontal).not.toBeNull();
		expect(modeNone).not.toBeNull();

		const vColor = first.host.querySelector(
			'[data-testid="chart-grid-vertical-color"]'
		) as HTMLInputElement;
		const vOpacity = first.host.querySelector(
			'[data-testid="chart-grid-vertical-opacity"]'
		) as HTMLInputElement;
		const vOpacityVal = first.host.querySelector(
			'[data-testid="chart-grid-vertical-opacity-value"]'
		) as HTMLElement;
		const hColor = first.host.querySelector(
			'[data-testid="chart-grid-horizontal-color"]'
		) as HTMLInputElement;
		const hOpacity = first.host.querySelector(
			'[data-testid="chart-grid-horizontal-opacity"]'
		) as HTMLInputElement;
		const hOpacityVal = first.host.querySelector(
			'[data-testid="chart-grid-horizontal-opacity-value"]'
		) as HTMLElement;

		expect(vColor.value).toBe('#2a2e39');
		expect(vOpacity.value).toBe('55');
		expect(vOpacityVal.textContent?.trim()).toBe('55%');
		expect(hColor.value).toBe('#2a2e39');
		expect(hOpacity.value).toBe('55');
		expect(hOpacityVal.textContent?.trim()).toBe('55%');
		expect(vColor.disabled).toBe(false);
		expect(hColor.disabled).toBe(false);

		// Set vivid distinct colors at 100% opacity
		setColorInput(vColor, '#ff0000');
		setRangeInput(vOpacity, 100);
		setColorInput(hColor, '#00ff00');
		setRangeInput(hOpacity, 100);
		await nextPaint();

		// Locate a red vertical grid line in the top of the main plot (y = 6)
		let verticalGridX = -1;
		for (let x = 20; x < rect.width - 90; x++) {
			const [r, g, b] = sampleCanvasPixel(canvas, x, 6);
			if (r > 230 && g < 20 && b < 20) {
				verticalGridX = x;
				break;
			}
		}
		expect(verticalGridX).toBeGreaterThan(0);

		// Locate a green horizontal grid line on the left side of the main plot (x = 4)
		let horizontalGridY = -1;
		for (let y = 20; y < rect.height - 150; y++) {
			const [r, g, b] = sampleCanvasPixel(canvas, 4, y);
			if (g > 230 && r < 20 && b < 20) {
				horizontalGridY = y;
				break;
			}
		}
		expect(horizontalGridY).toBeGreaterThan(0);

		// Verify vertical grid line extends into the RSI Pane (near bottom of RSI Pane, above Time Scale)
		// and NO horizontal green grid lines appear in the RSI Pane
		const rsiBottomY = Math.round(rect.height - 34);
		const rsiVerticalPixel = sampleCanvasPixel(canvas, verticalGridX, rsiBottomY);
		expect(rsiVerticalPixel[0]).toBeGreaterThan(220);
		expect(rsiVerticalPixel[1]).toBeLessThan(20);
		expect(rsiVerticalPixel[2]).toBeLessThan(20);

		let greenPixelsInRsi = 0;
		for (let y = Math.round(rect.height - 110); y <= rsiBottomY; y++) {
			const [r, g, b] = sampleCanvasPixel(canvas, 4, y);
			if (g > 200 && r < 30 && b < 30) greenPixelsInRsi++;
		}
		expect(greenPixelsInRsi).toBe(0);

		// Adjust vertical opacity to 50% -> blended over black (~128, 0, 0) in both panes
		setRangeInput(vOpacity, 50);
		await nextPaint();
		expect(vOpacityVal.textContent?.trim()).toBe('50%');
		const mainHalfRed = sampleCanvasPixel(canvas, verticalGridX, 6);
		const rsiHalfRed = sampleCanvasPixel(canvas, verticalGridX, rsiBottomY);
		expect(mainHalfRed[0]).toBeGreaterThan(110);
		expect(mainHalfRed[0]).toBeLessThan(145);
		expect(rsiHalfRed[0]).toBeGreaterThan(110);
		expect(rsiHalfRed[0]).toBeLessThan(145);

		// Switch to Vertical only -> horizontal controls disabled & dimmed, horizontal grid hidden, vertical stays
		modeVertical.click();
		await nextPaint();
		expect(vColor.disabled).toBe(false);
		expect(vOpacity.disabled).toBe(false);
		expect(hColor.disabled).toBe(true);
		expect(hOpacity.disabled).toBe(true);
		expect(Number(getComputedStyle(hColor.closest('div.grid')!).opacity)).toBeLessThan(1);
		expect(Number(getComputedStyle(vColor.closest('div.grid')!).opacity)).toBe(1);
		expect(sampleCanvasPixel(canvas, 4, horizontalGridY).slice(0, 3)).toEqual([0, 0, 0]);
		expect(sampleCanvasPixel(canvas, verticalGridX, 6)[0]).toBeGreaterThan(110);
		expect(sampleCanvasPixel(canvas, verticalGridX, rsiBottomY)[0]).toBeGreaterThan(110);

		// Switch to Horizontal only -> vertical controls disabled & dimmed, horizontal restored with saved color/opacity
		modeHorizontal.click();
		await nextPaint();
		expect(vColor.disabled).toBe(true);
		expect(vOpacity.disabled).toBe(true);
		expect(hColor.disabled).toBe(false);
		expect(hOpacity.disabled).toBe(false);
		expect(Number(getComputedStyle(vColor.closest('div.grid')!).opacity)).toBeLessThan(1);
		expect(Number(getComputedStyle(hColor.closest('div.grid')!).opacity)).toBe(1);
		expect(hColor.value).toBe('#00ff00');
		expect(hOpacity.value).toBe('100');
		expect(sampleCanvasPixel(canvas, 4, horizontalGridY)[1]).toBeGreaterThan(230);
		expect(sampleCanvasPixel(canvas, verticalGridX, 6).slice(0, 3)).toEqual([0, 0, 0]);
		expect(sampleCanvasPixel(canvas, verticalGridX, rsiBottomY).slice(0, 3)).toEqual([0, 0, 0]);

		// Switch to None -> both axes disabled and hidden
		modeNone.click();
		await nextPaint();
		expect(vColor.disabled).toBe(true);
		expect(vOpacity.disabled).toBe(true);
		expect(hColor.disabled).toBe(true);
		expect(hOpacity.disabled).toBe(true);
		expect(sampleCanvasPixel(canvas, 4, horizontalGridY).slice(0, 3)).toEqual([0, 0, 0]);
		expect(sampleCanvasPixel(canvas, verticalGridX, 6).slice(0, 3)).toEqual([0, 0, 0]);
		expect(sampleCanvasPixel(canvas, verticalGridX, rsiBottomY).slice(0, 3)).toEqual([0, 0, 0]);

		// Switch back to Both -> both axes re-enabled with saved values intact
		modeBoth.click();
		await nextPaint();
		expect(vColor.value).toBe('#ff0000');
		expect(vOpacity.value).toBe('50');
		expect(hColor.value).toBe('#00ff00');
		expect(hOpacity.value).toBe('100');

		// Verify grid preferences persist across Timeframe and Pair switches
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.startsWith('/api/candles')) {
					const parsed = new URL(url, window.location.origin);
					const tf = (parsed.searchParams.get('tf') ?? '1D') as '1H' | '4H' | '1D' | '1W' | '1M';
					const instrument = (parsed.searchParams.get('instrument') ?? 'KRAKEN:BTC-USD').replace(
						'-',
						'/'
					);
					return Promise.resolve(
						new Response(
							JSON.stringify({
								instrument,
								timeframe: tf,
								candles: makeCandles(3600, 30),
								stale: false
							}),
							{ status: 200, headers: { 'Content-Type': 'application/json' } }
						)
					);
				}
				return Promise.resolve(new Response(JSON.stringify({ drawings: [] }), { status: 200 }));
			})
		);

		await page.getByRole('button', { name: 'Done' }).click();
		await nextPaint();
		await page.getByRole('button', { name: '4H', exact: true }).click();
		await nextPaint();
		await page.getByRole('button', { name: /BTC\/USD/ }).click();
		await nextPaint();
		await page.getByRole('option', { name: /ETH\/USD/ }).click();
		await nextPaint();

		gearBtn.click();
		await nextPaint();
		expect(
			(first.host.querySelector('[data-testid="chart-grid-vertical-color"]') as HTMLInputElement)
				.value
		).toBe('#ff0000');
		expect(
			(first.host.querySelector('[data-testid="chart-grid-horizontal-color"]') as HTMLInputElement)
				.value
		).toBe('#00ff00');

		// Simulate page reload and verify persistence
		await first.rendered.unmount();
		first.host.remove();
		hosts.pop();

		const second = await mountPage();
		const reloadedGear = second.host.querySelector(
			'header [data-testid="chart-settings-btn"]'
		) as HTMLButtonElement;
		reloadedGear.click();
		await nextPaint();
		expect(
			(second.host.querySelector('[data-testid="chart-grid-vertical-color"]') as HTMLInputElement)
				.value
		).toBe('#ff0000');
		expect(
			(second.host.querySelector('[data-testid="chart-grid-vertical-opacity"]') as HTMLInputElement)
				.value
		).toBe('50');
		expect(
			(second.host.querySelector('[data-testid="chart-grid-horizontal-color"]') as HTMLInputElement)
				.value
		).toBe('#00ff00');

		// Reset defaults restores grid settings too
		await page.getByRole('button', { name: 'Reset defaults' }).click();
		await nextPaint();
		expect(
			(
				second.host.querySelector('[data-testid="chart-grid-mode-both"]') as HTMLButtonElement
			).getAttribute('aria-pressed')
		).toBe('true');
		expect(
			(second.host.querySelector('[data-testid="chart-grid-vertical-color"]') as HTMLInputElement)
				.value
		).toBe('#2a2e39');
		expect(
			(second.host.querySelector('[data-testid="chart-grid-vertical-opacity"]') as HTMLInputElement)
				.value
		).toBe('55');
		expect(
			(second.host.querySelector('[data-testid="chart-grid-horizontal-color"]') as HTMLInputElement)
				.value
		).toBe('#2a2e39');
		expect(
			(
				second.host.querySelector(
					'[data-testid="chart-grid-horizontal-opacity"]'
				) as HTMLInputElement
			).value
		).toBe('55');
	});
});
