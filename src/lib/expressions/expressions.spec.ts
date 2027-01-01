import { describe, expect, it } from 'vitest';
import type { Candle, Instrument } from '#lib/types/market.ts';
import {
	evaluateExpressionCandle,
	extractOperandAtCursor,
	formatCanonicalExpression,
	formatCompactExpression,
	formatInsertedOperand,
	isChartExpression,
	isExpressionDraft,
	isValidChartSelection,
	parseResolvedExpression,
	replaceOperandAtCursor,
	resolveChartExpression
} from '#lib/expressions/index.ts';

function makeKraken(base: string, quote: string, priceDecimals = 1): Instrument {
	const symbol = `${base}/${quote}`;
	return {
		id: `KRAKEN:${symbol}`,
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol,
		displayName: symbol,
		base,
		quote,
		wireSymbol: symbol,
		priceDecimals,
		volumeDecimals: 8
	};
}

function makeOkx(base: string, quote: string, priceDecimals = 1): Instrument {
	const symbol = `${base}/${quote}`;
	return {
		id: `OKX:${symbol}`,
		provider: 'okx',
		assetClass: 'crypto',
		exchange: 'OKX',
		symbol,
		displayName: symbol,
		base,
		quote,
		wireSymbol: symbol,
		priceDecimals,
		volumeDecimals: 8
	};
}

function makeStock(exchange: string, symbol: string, displayName: string): Instrument {
	return {
		id: `${exchange}:${symbol}`,
		provider: 'alpaca',
		assetClass: 'us_equity',
		exchange,
		symbol,
		displayName,
		base: null,
		quote: null,
		wireSymbol: symbol,
		priceDecimals: 2,
		volumeDecimals: 0
	};
}

const CATALOG: Instrument[] = [
	makeKraken('BTC', 'USD', 1),
	makeKraken('BTC', 'USDT', 1),
	makeOkx('BTC', 'USDT', 1),
	makeKraken('ETH', 'USD', 2),
	makeStock('NASDAQ', 'AAPL', 'Apple Inc.'),
	makeStock('NASDAQ', 'NVDA', 'NVIDIA Corporation'),
	makeStock('NYSE', 'BRK.B', 'Berkshire Hathaway Inc.')
];

describe('Chart Expressions', () => {
	it('resolves BTCUSD * 3 / 2 and scales every OHLC price by 1.5 with zero volume', () => {
		const resolved = resolveChartExpression('BTCUSD * 3 / 2', CATALOG);
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;

		expect(resolved.value.canonical).toBe('KRAKEN:BTC/USD * 3 / 2');
		expect(resolved.value.instruments).toEqual(['KRAKEN:BTC/USD']);

		const source: Candle = {
			openTime: 1704067200,
			open: 100,
			high: 120,
			low: 90,
			close: 110,
			volume: 500,
			isClosed: false
		};
		const scaled = evaluateExpressionCandle(resolved.value.ast, { 'KRAKEN:BTC/USD': source });
		expect(scaled).toEqual({
			openTime: 1704067200,
			open: 150,
			high: 180,
			low: 135,
			close: 165,
			volume: 0,
			isClosed: false
		});
	});

	it('respects operator precedence, left-to-right associativity, unary negatives, decimals, and parentheses', () => {
		const candle: Candle = {
			openTime: 1704067200,
			open: 10,
			high: 12,
			low: 8,
			close: 11,
			volume: 200,
			isClosed: true
		};

		// Addition + multiplication precedence: 10 + 2 * 3 = 16 (not 36)
		const addMul = resolveChartExpression('AAPL + 2 * 3', CATALOG);
		expect(addMul.ok).toBe(true);
		if (!addMul.ok) return;
		expect(evaluateExpressionCandle(addMul.value.ast, { 'NASDAQ:AAPL': candle })?.open).toBe(16);

		// Left-to-right subtraction: (10 - 3) - 2 = 5 (not 10 - (3 - 2) = 9)
		const subAssoc = resolveChartExpression('AAPL - 3 - 2', CATALOG);
		expect(subAssoc.ok).toBe(true);
		if (!subAssoc.ok) return;
		expect(evaluateExpressionCandle(subAssoc.value.ast, { 'NASDAQ:AAPL': candle })?.open).toBe(5);

		// Parentheses override precedence: (10 + 2) * 0.5 = 6
		const parens = resolveChartExpression('(AAPL + 2) * 0.5', CATALOG);
		expect(parens.ok).toBe(true);
		if (!parens.ok) return;
		expect(evaluateExpressionCandle(parens.value.ast, { 'NASDAQ:AAPL': candle })?.open).toBe(6);

		// Unary negative flips high and low bounds: -[8, 12] = [-12, -8]
		const negated = resolveChartExpression('-AAPL', CATALOG);
		expect(negated.ok).toBe(true);
		if (!negated.ok) return;
		expect(evaluateExpressionCandle(negated.value.ast, { 'NASDAQ:AAPL': candle })).toEqual({
			openTime: 1704067200,
			open: -10,
			high: -8,
			low: -12,
			close: -11,
			volume: 0,
			isClosed: true
		});

		// Explicitly qualified Pair and dotted Ticker
		const qualified = resolveChartExpression('KRAKEN:BTC/USD * 1.5', CATALOG);
		expect(qualified.ok).toBe(true);
		if (!qualified.ok) return;
		expect(qualified.value.canonical).toBe('KRAKEN:BTC/USD * 1.5');

		const dotted = resolveChartExpression('BRK.B / 2', CATALOG);
		expect(dotted.ok).toBe(true);
		if (!dotted.ok) return;
		expect(dotted.value.canonical).toBe('NYSE:BRK.B / 2');
	});

	it('rejects malformed input, constants alone, constant-zero divisors, and unknown or ambiguous instruments', () => {
		const malformed = resolveChartExpression('BTCUSD *', CATALOG);
		expect(malformed.ok).toBe(false);
		if (!malformed.ok) expect(malformed.error.code).toBe('syntax');

		const unclosed = resolveChartExpression('(BTCUSD + 1', CATALOG);
		expect(unclosed.ok).toBe(false);
		if (!unclosed.ok) expect(unclosed.error.code).toBe('syntax');

		const constantOnly = resolveChartExpression('3 * 2 + 1', CATALOG);
		expect(constantOnly.ok).toBe(false);
		if (!constantOnly.ok) expect(constantOnly.error.code).toBe('constant_only');

		const bareNumber = resolveChartExpression('42', CATALOG);
		expect(bareNumber.ok).toBe(false);
		if (!bareNumber.ok) expect(bareNumber.error.code).toBe('constant_only');

		const divZero = resolveChartExpression('BTCUSD / 0', CATALOG);
		expect(divZero.ok).toBe(false);
		if (!divZero.ok) expect(divZero.error.code).toBe('division_by_zero');

		const divExprZero = resolveChartExpression('BTCUSD / (2 - 2)', CATALOG);
		expect(divExprZero.ok).toBe(false);
		if (!divExprZero.ok) expect(divExprZero.error.code).toBe('division_by_zero');

		const unknown = resolveChartExpression('NOPE * 2', CATALOG);
		expect(unknown.ok).toBe(false);
		if (!unknown.ok) expect(unknown.error.code).toBe('unknown_instrument');

		const ambiguous = resolveChartExpression('BTCUSDT * 2', CATALOG);
		expect(ambiguous.ok).toBe(false);
		if (!ambiguous.ok) {
			expect(ambiguous.error.code).toBe('ambiguous_instrument');
			expect(ambiguous.error.candidates?.map((c) => c.id)).toEqual([
				'KRAKEN:BTC/USDT',
				'OKX:BTC/USDT'
			]);
		}
	});

	it('normalizes canonical identity by dropping spacing, casing, and redundant parens while preserving meaningful grouping', () => {
		const a = resolveChartExpression('btcusd*3/2', CATALOG);
		const b = resolveChartExpression('((KRAKEN:BTC/USD * 3) / 2)', CATALOG);
		const c = resolveChartExpression('KRAKEN:BTC/USD * (3 / 2)', CATALOG);
		expect(a.ok && b.ok && c.ok).toBe(true);
		if (!a.ok || !b.ok || !c.ok) return;

		expect(formatCanonicalExpression(a.value.ast)).toBe('KRAKEN:BTC/USD * 3 / 2');
		expect(formatCanonicalExpression(b.value.ast)).toBe('KRAKEN:BTC/USD * 3 / 2');
		expect(formatCanonicalExpression(c.value.ast)).toBe('KRAKEN:BTC/USD * (3 / 2)');
		expect(a.value.canonical).toBe(b.value.canonical);
		expect(a.value.canonical).not.toBe(c.value.canonical);

		expect(isChartExpression('KRAKEN:BTC/USD')).toBe(false);
		expect(isChartExpression('KRAKEN:BTC/USD * 3 / 2')).toBe(true);
		expect(isChartExpression('-NASDAQ:AAPL')).toBe(true);
		expect(isValidChartSelection('KRAKEN:BTC/USD')).toBe(true);
		expect(isValidChartSelection('KRAKEN:BTC/USD * 3 / 2')).toBe(true);
		expect(isValidChartSelection('not valid *')).toBe(false);

		const reparsed = parseResolvedExpression('KRAKEN:BTC/USD * 3 / 2');
		expect(reparsed?.canonical).toBe('KRAKEN:BTC/USD * 3 / 2');
		expect(reparsed?.instruments).toEqual(['KRAKEN:BTC/USD']);
	});

	it('distinguishes plain Instrument searches from Chart Expression drafts', () => {
		// Plain Instrument searches stay in plain search mode
		expect(isExpressionDraft('BTC/USD', CATALOG)).toBe(false);
		expect(isExpressionDraft('BTC-USD', CATALOG)).toBe(false);
		expect(isExpressionDraft('BTCUSD', CATALOG)).toBe(false);
		expect(isExpressionDraft('KRAKEN:BTC/USD', CATALOG)).toBe(false);
		expect(isExpressionDraft('BTC/', CATALOG)).toBe(false);
		expect(isExpressionDraft('BTC/U', CATALOG)).toBe(false);
		expect(isExpressionDraft('AAPL', CATALOG)).toBe(false);
		expect(isExpressionDraft('BRK.B', CATALOG)).toBe(false);
		expect(isExpressionDraft('Apple', CATALOG)).toBe(false);

		// Expression drafts trigger expression parsing
		expect(isExpressionDraft('BTCUSD * 3 / 2', CATALOG)).toBe(true);
		expect(isExpressionDraft('KRAKEN:BTC/USD * 3 / 2', CATALOG)).toBe(true);
		expect(isExpressionDraft('BTCUSD / 2', CATALOG)).toBe(true);
		expect(isExpressionDraft('KRAKEN:BTC/USD / 2', CATALOG)).toBe(true);
		expect(isExpressionDraft('AAPL - 10', CATALOG)).toBe(true);
		expect(isExpressionDraft('-BTCUSD', CATALOG)).toBe(true);
		expect(isExpressionDraft('42', CATALOG)).toBe(true);
		expect(isExpressionDraft('BTCUSD / 0', CATALOG)).toBe(true);
		expect(isExpressionDraft('(BTCUSD + 1)', CATALOG)).toBe(true);

		// Compact arithmetic between complete operands and trailing operators after complete operands
		expect(isExpressionDraft('AAPL/NVDA', CATALOG)).toBe(true);
		expect(isExpressionDraft('AAPL-NVDA', CATALOG)).toBe(true);
		expect(isExpressionDraft('BRK.B / AAPL', CATALOG)).toBe(true);
		expect(isExpressionDraft('BRK.B/AAPL', CATALOG)).toBe(true);
		expect(isExpressionDraft('AAPL/', CATALOG)).toBe(true);
		expect(isExpressionDraft('AAPL-', CATALOG)).toBe(true);
		expect(isExpressionDraft('BTCUSD/', CATALOG)).toBe(true);
		expect(isExpressionDraft('BTC-', CATALOG)).toBe(false);
		expect(isExpressionDraft('KRAKEN:BTC/', CATALOG)).toBe(false);
	});

	it('resolves compact arithmetic and dotted Tickers across Stocks and Exchanges', () => {
		const ratio = resolveChartExpression('AAPL/NVDA', CATALOG);
		expect(ratio.ok).toBe(true);
		if (ratio.ok) expect(ratio.value.canonical).toBe('NASDAQ:AAPL / NASDAQ:NVDA');

		const spread = resolveChartExpression('AAPL-NVDA', CATALOG);
		expect(spread.ok).toBe(true);
		if (spread.ok) expect(spread.value.canonical).toBe('NASDAQ:AAPL - NASDAQ:NVDA');

		const dotted = resolveChartExpression('BRK.B / AAPL', CATALOG);
		expect(dotted.ok).toBe(true);
		if (dotted.ok) expect(dotted.value.canonical).toBe('NYSE:BRK.B / NASDAQ:AAPL');

		const exchangeCompare = resolveChartExpression('KRAKEN:BTCUSDT / OKX:BTCUSDT', CATALOG);
		expect(exchangeCompare.ok).toBe(true);
		if (exchangeCompare.ok) {
			expect(exchangeCompare.value.canonical).toBe('KRAKEN:BTC/USDT / OKX:BTC/USDT');
		}
	});

	it('extracts and replaces only the operand at the cursor across arithmetic expressions', () => {
		// Left and right operands in compact arithmetic
		expect(extractOperandAtCursor('AAPL/NVDA', 2)).toEqual({
			query: 'AAPL',
			start: 0,
			end: 4,
			isNumber: false
		});
		expect(extractOperandAtCursor('AAPL/NVDA', 7)).toEqual({
			query: 'NVDA',
			start: 5,
			end: 9,
			isNumber: false
		});

		// Empty operand slot right after trailing operator
		expect(extractOperandAtCursor('AAPL / ', 7)).toEqual({
			query: '',
			start: 7,
			end: 7,
			isNumber: false
		});
		expect(extractOperandAtCursor('AAPL/', 5)).toEqual({
			query: '',
			start: 5,
			end: 5,
			isNumber: false
		});

		// Exchange-qualified crypto pair keeps its internal slash intact
		expect(extractOperandAtCursor('KRAKEN:BTC/USDT / OKX:BTC/USDT', 10)).toEqual({
			query: 'KRAKEN:BTC/USDT',
			start: 0,
			end: 15,
			isNumber: false
		});
		expect(extractOperandAtCursor('KRAKEN:BTC/USDT / OKX:BTC/USDT', 24)).toEqual({
			query: 'OKX:BTC/USDT',
			start: 18,
			end: 30,
			isNumber: false
		});

		// Partial Exchange qualifier and dotted Ticker
		expect(extractOperandAtCursor('AAPL / KRAKEN:', 14)).toEqual({
			query: 'KRAKEN:',
			start: 7,
			end: 14,
			isNumber: false
		});
		expect(extractOperandAtCursor('BRK.B / AAPL', 3)).toEqual({
			query: 'BRK.B',
			start: 0,
			end: 5,
			isNumber: false
		});

		// Numeric literal is flagged as isNumber
		expect(extractOperandAtCursor('BTCUSD * 3 / 2', 10)).toEqual({
			query: '3',
			start: 9,
			end: 10,
			isNumber: true
		});

		// Replacing only the targeted operand keeps the rest of the draft untouched
		const span = extractOperandAtCursor('AAPL / nv', 9);
		expect(replaceOperandAtCursor('AAPL / nv', span, 'NVDA')).toEqual({
			text: 'AAPL / NVDA',
			cursor: 11
		});

		const leftSpan = extractOperandAtCursor('BRK / NVDA', 3);
		expect(replaceOperandAtCursor('BRK / NVDA', leftSpan, 'BRK.B')).toEqual({
			text: 'BRK.B / NVDA',
			cursor: 5
		});
	});

	it('formats inserted operands compactly when unique and Exchange-qualified when ambiguous or prefixed', () => {
		const btcUsd = CATALOG.find((i) => i.id === 'KRAKEN:BTC/USD')!;
		const krakenBtcUsdt = CATALOG.find((i) => i.id === 'KRAKEN:BTC/USDT')!;
		const aapl = CATALOG.find((i) => i.id === 'NASDAQ:AAPL')!;

		expect(formatInsertedOperand(btcUsd, CATALOG, 'btc')).toBe('BTCUSD');
		expect(formatInsertedOperand(btcUsd, CATALOG, 'KRAKEN:BTC')).toBe('KRAKEN:BTC/USD');
		expect(formatInsertedOperand(krakenBtcUsdt, CATALOG, 'btcusdt')).toBe('KRAKEN:BTC/USDT');
		expect(formatInsertedOperand(aapl, CATALOG, 'aap')).toBe('AAPL');
	});

	it('formats compact expression headers with Exchange qualifiers only where needed', () => {
		// Plain Instruments remain unchanged
		expect(formatCompactExpression('KRAKEN:BTC/USD', CATALOG)).toBe('KRAKEN:BTC/USD');

		// Unique operands omit Exchange qualifiers and use compact Pair names
		expect(formatCompactExpression('KRAKEN:BTC/USD * 3 / 2', CATALOG)).toBe('BTCUSD * 3 / 2');
		expect(formatCompactExpression('NASDAQ:AAPL / NASDAQ:NVDA', CATALOG)).toBe('AAPL / NVDA');
		expect(formatCompactExpression('NYSE:BRK.B / NASDAQ:AAPL', CATALOG)).toBe('BRK.B / AAPL');

		// Ambiguous operands retain Exchange qualifiers
		expect(formatCompactExpression('KRAKEN:BTC/USDT / OKX:BTC/USDT', CATALOG)).toBe(
			'KRAKEN:BTCUSDT / OKX:BTCUSDT'
		);
		expect(formatCompactExpression('KRAKEN:BTC/USDT / KRAKEN:ETH/USD', CATALOG)).toBe(
			'KRAKEN:BTCUSDT / ETHUSD'
		);

		// Empty catalog preserves qualifiers safely
		expect(formatCompactExpression('KRAKEN:BTC/USD * 3 / 2', [])).toBe('KRAKEN:BTCUSD * 3 / 2');
	});
});
