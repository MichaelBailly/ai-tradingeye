import { describe, expect, it } from 'vitest';
import { isGapCandle, type Candle, type Instrument } from '#lib/types/market.ts';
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

		// Space-free / and - after compact Exchange-qualified crypto Pairs
		const compactCrossRatio = resolveChartExpression('KRAKEN:BTCUSD/AAPL', CATALOG);
		expect(compactCrossRatio.ok).toBe(true);
		if (compactCrossRatio.ok) {
			expect(compactCrossRatio.value.canonical).toBe('KRAKEN:BTC/USD / NASDAQ:AAPL');
		}

		const compactCryptoSpread = resolveChartExpression('KRAKEN:BTCUSD-ETHUSD', CATALOG);
		expect(compactCryptoSpread.ok).toBe(true);
		if (compactCryptoSpread.ok) {
			expect(compactCryptoSpread.value.canonical).toBe('KRAKEN:BTC/USD - KRAKEN:ETH/USD');
		}

		// Space-free / after slash or hyphen Exchange-qualified crypto Pairs
		const slashPairRatio = resolveChartExpression('KRAKEN:BTC/USD/OKX:BTC/USDT', CATALOG);
		expect(slashPairRatio.ok).toBe(true);
		if (slashPairRatio.ok) {
			expect(slashPairRatio.value.canonical).toBe('KRAKEN:BTC/USD / OKX:BTC/USDT');
		}

		const hyphenPairDiv = resolveChartExpression('OKX:BTC-USDT/2', CATALOG);
		expect(hyphenPairDiv.ok).toBe(true);
		if (hyphenPairDiv.ok) {
			expect(hyphenPairDiv.value.canonical).toBe('OKX:BTC/USDT / 2');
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

		// Space-free operator after compact Exchange-qualified crypto Pair splits operands
		expect(extractOperandAtCursor('KRAKEN:BTCUSD/AAPL', 10)).toEqual({
			query: 'KRAKEN:BTCUSD',
			start: 0,
			end: 13,
			isNumber: false
		});
		expect(extractOperandAtCursor('KRAKEN:BTCUSD/AAPL', 16)).toEqual({
			query: 'AAPL',
			start: 14,
			end: 18,
			isNumber: false
		});
		expect(extractOperandAtCursor('KRAKEN:BTCUSD/', 14)).toEqual({
			query: '',
			start: 14,
			end: 14,
			isNumber: false
		});
		expect(extractOperandAtCursor('KRAKEN:BTC/', 11)).toEqual({
			query: 'KRAKEN:BTC/',
			start: 0,
			end: 11,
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

	it('evaluates AAPL / NVDA with separate open/close and exact theoretical bounds per ADR-0024', () => {
		const resolved = resolveChartExpression('AAPL / NVDA', CATALOG);
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;

		expect(resolved.value.canonical).toBe('NASDAQ:AAPL / NASDAQ:NVDA');
		expect(resolved.value.instruments).toEqual(['NASDAQ:AAPL', 'NASDAQ:NVDA']);

		const aapl: Candle = {
			openTime: 1704067200,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 1_000_000,
			isClosed: true
		};
		const nvda: Candle = {
			openTime: 1704067200,
			open: 100,
			high: 120,
			low: 90,
			close: 105,
			volume: 2_000_000,
			isClosed: true
		};

		const ratio = evaluateExpressionCandle(resolved.value.ast, {
			'NASDAQ:AAPL': aapl,
			'NASDAQ:NVDA': nvda
		});
		expect(ratio).toEqual({
			openTime: 1704067200,
			open: 2,
			high: 220 / 90,
			low: 190 / 120,
			close: 2,
			volume: 0,
			isClosed: true
		});

		// Candle remains forming (isClosed: false) until every constituent is closed
		const partial = evaluateExpressionCandle(resolved.value.ast, {
			'NASDAQ:AAPL': { ...aapl, isClosed: true },
			'NASDAQ:NVDA': { ...nvda, isClosed: false }
		});
		expect(partial?.isClosed).toBe(false);
	});

	it('combines signed ranges correctly for nested arithmetic, weighted baskets, and cross-Exchange Pairs', () => {
		const aapl: Candle = {
			openTime: 1704067200,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 100,
			isClosed: true
		};
		const nvda: Candle = {
			openTime: 1704067200,
			open: 100,
			high: 120,
			low: 90,
			close: 105,
			volume: 100,
			isClosed: true
		};

		// Weighted basket: 0.6 * AAPL + 0.4 * NVDA
		const basket = resolveChartExpression('0.6 * AAPL + 0.4 * NVDA', CATALOG);
		expect(basket.ok).toBe(true);
		if (!basket.ok) return;
		expect(
			evaluateExpressionCandle(basket.value.ast, {
				'NASDAQ:AAPL': aapl,
				'NASDAQ:NVDA': nvda
			})
		).toEqual({
			openTime: 1704067200,
			open: 0.6 * 200 + 0.4 * 100,
			high: 0.6 * 220 + 0.4 * 120,
			low: 0.6 * 190 + 0.4 * 90,
			close: 0.6 * 210 + 0.4 * 105,
			volume: 0,
			isClosed: true
		});

		// Mixed-sign product: (AAPL - 250) in [-60, -30], (NVDA - 110) in [-20, 10]
		// Endpoints: (-60)*(-20)=1200, (-60)*(10)=-600, (-30)*(-20)=600, (-30)*(10)=-300 -> [-600, 1200]
		const nestedSigned = resolveChartExpression('(AAPL - 250) * (NVDA - 110)', CATALOG);
		expect(nestedSigned.ok).toBe(true);
		if (!nestedSigned.ok) return;
		expect(
			evaluateExpressionCandle(nestedSigned.value.ast, {
				'NASDAQ:AAPL': aapl,
				'NASDAQ:NVDA': nvda
			})
		).toEqual({
			openTime: 1704067200,
			open: (200 - 250) * (100 - 110),
			high: 1200,
			low: -600,
			close: (210 - 250) * (105 - 110),
			volume: 0,
			isClosed: true
		});

		// Negative denominator: AAPL / (NVDA - 150) where NVDA - 150 in [-60, -30]
		// Endpoints: 190/-60 = -19/6, 190/-30 = -19/3, 220/-60 = -11/3, 220/-30 = -22/3
		const negDenom = resolveChartExpression('AAPL / (NVDA - 150)', CATALOG);
		expect(negDenom.ok).toBe(true);
		if (!negDenom.ok) return;
		expect(
			evaluateExpressionCandle(negDenom.value.ast, {
				'NASDAQ:AAPL': aapl,
				'NASDAQ:NVDA': nvda
			})
		).toEqual({
			openTime: 1704067200,
			open: 200 / -50,
			high: 190 / -60,
			low: 220 / -30,
			close: 210 / -45,
			volume: 0,
			isClosed: true
		});

		// Same Pair on two Exchanges
		const crossExchange = resolveChartExpression('KRAKEN:BTCUSDT / OKX:BTCUSDT', CATALOG);
		expect(crossExchange.ok).toBe(true);
		if (!crossExchange.ok) return;
		expect(crossExchange.value.canonical).toBe('KRAKEN:BTC/USDT / OKX:BTC/USDT');
		expect(crossExchange.value.instruments).toEqual(['KRAKEN:BTC/USDT', 'OKX:BTC/USDT']);
	});

	it('preserves exact simple identities for AAPL - AAPL and AAPL / AAPL where defined', () => {
		const aapl: Candle = {
			openTime: 1704067200,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 100,
			isClosed: true
		};

		const selfSub = resolveChartExpression('AAPL - AAPL', CATALOG);
		expect(selfSub.ok).toBe(true);
		if (!selfSub.ok) return;
		expect(selfSub.value.instruments).toEqual(['NASDAQ:AAPL']);
		expect(evaluateExpressionCandle(selfSub.value.ast, { 'NASDAQ:AAPL': aapl })).toEqual({
			openTime: 1704067200,
			open: 0,
			high: 0,
			low: 0,
			close: 0,
			volume: 0,
			isClosed: true
		});

		const selfDiv = resolveChartExpression('AAPL / AAPL', CATALOG);
		expect(selfDiv.ok).toBe(true);
		if (!selfDiv.ok) return;
		expect(selfDiv.value.instruments).toEqual(['NASDAQ:AAPL']);
		expect(evaluateExpressionCandle(selfDiv.value.ast, { 'NASDAQ:AAPL': aapl })).toEqual({
			openTime: 1704067200,
			open: 1,
			high: 1,
			low: 1,
			close: 1,
			volume: 0,
			isClosed: true
		});

		// Undefined when denominator range includes zero (e.g. (AAPL - 200) / (AAPL - 200) with range [-10, 20])
		const selfDivAcrossZero = resolveChartExpression('(AAPL - 200) / (AAPL - 200)', CATALOG);
		expect(selfDivAcrossZero.ok).toBe(true);
		if (!selfDivAcrossZero.ok) return;
		const selfDivGap = evaluateExpressionCandle(selfDivAcrossZero.value.ast, {
			'NASDAQ:AAPL': aapl
		});
		expect(selfDivGap).not.toBeNull();
		expect(isGapCandle(selfDivGap)).toBe(true);
		expect(selfDivGap?.openTime).toBe(1704067200);
		expect(selfDivGap?.isClosed).toBe(true);
		expect(selfDivGap?.gapReason).toMatch(/zero/i);
	});

	it('reserves an explained gap Candle when a denominator range contains zero, including either endpoint', () => {
		const resolved = resolveChartExpression('AAPL / (NVDA - 100)', CATALOG);
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;

		const aapl: Candle = {
			openTime: 1704067200,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 100,
			isClosed: true
		};

		// Zero strictly inside range (90..120), upper endpoint (90..100), lower endpoint (100..120)
		for (const [low, high, open, close] of [
			[90, 120, 95, 110],
			[90, 100, 92, 98],
			[100, 120, 105, 115]
		] as const) {
			const nvda: Candle = {
				openTime: 1704067200,
				open,
				high,
				low,
				close,
				volume: 100,
				isClosed: true
			};
			const result = evaluateExpressionCandle(resolved.value.ast, {
				'NASDAQ:AAPL': aapl,
				'NASDAQ:NVDA': nvda
			});
			expect(result).not.toBeNull();
			expect(isGapCandle(result)).toBe(true);
			expect(result?.openTime).toBe(1704067200);
			expect(result?.volume).toBe(0);
			expect(result?.isClosed).toBe(true);
			expect(result?.gapReason).toMatch(/denominator.*zero/i);
		}

		// Strictly positive denominator range (101..120) produces a defined Candle
		const positiveNvda: Candle = {
			openTime: 1704067200,
			open: 110,
			high: 120,
			low: 101,
			close: 105,
			volume: 100,
			isClosed: false
		};
		const defined = evaluateExpressionCandle(resolved.value.ast, {
			'NASDAQ:AAPL': aapl,
			'NASDAQ:NVDA': positiveNvda
		});
		expect(defined).not.toBeNull();
		expect(isGapCandle(defined)).toBe(false);
		expect(defined?.gapReason).toBeUndefined();
		expect(defined?.open).toBe(20);
		expect(defined?.close).toBe(42);
		expect(defined?.low).toBeCloseTo(190 / 20, 10);
		expect(defined?.high).toBeCloseTo(220 / 1, 10);
		expect(defined?.isClosed).toBe(false);

		// Missing constituent still returns null (omitted period, not an undefined-calculation gap)
		expect(evaluateExpressionCandle(resolved.value.ast, { 'NASDAQ:AAPL': aapl })).toBeNull();
	});

	it('accepts up to 512 characters and rejects 513 characters with actionable feedback', () => {
		// Exact 512-char draft using unqualified BTCUSD (canonical expands to 520 chars)
		const exact512 = 'BTCUSD + 100' + ' + 1'.repeat(125);
		expect(exact512.length).toBe(512);
		const ok512 = resolveChartExpression(exact512, CATALOG);
		expect(ok512.ok).toBe(true);
		if (!ok512.ok) return;
		expect(ok512.value.instruments).toEqual(['KRAKEN:BTC/USD']);
		// Canonical form from a valid 512-char input must remain valid at identity/persistence boundaries
		expect(parseResolvedExpression(ok512.value.canonical)?.canonical).toBe(ok512.value.canonical);
		expect(isValidChartSelection(ok512.value.canonical)).toBe(true);

		// 513 characters must be rejected
		const over513 = 'BTCUSD + 1000' + ' + 1'.repeat(125);
		expect(over513.length).toBe(513);
		const fail513 = resolveChartExpression(over513, CATALOG);
		expect(fail513.ok).toBe(false);
		if (!fail513.ok) {
			expect(fail513.error.code).toBe('limit_exceeded');
			expect(fail513.error.message).toContain('512');
			expect(fail513.error.start).toBe(512);
			expect(fail513.error.end).toBe(513);
		}

		// Non-canonical padded string > 512 chars and over-limit canonical strings are rejected
		expect(isValidChartSelection(' '.repeat(500) + 'KRAKEN:BTC/USD * 2')).toBe(false);
		expect(isValidChartSelection('KRAKEN:BTC/USD + 1000' + ' + 1'.repeat(125))).toBe(false);
	});

	it('accepts up to 16 levels of nested parentheses and rejects 17 levels', () => {
		const depth16 = `${'('.repeat(16)}BTCUSD * 2${')'.repeat(16)}`;
		const ok16 = resolveChartExpression(depth16, CATALOG);
		expect(ok16.ok).toBe(true);
		if (ok16.ok) {
			expect(ok16.value.canonical).toBe('KRAKEN:BTC/USD * 2');
		}

		// Sequential non-nested pairs (> 16 pairs, depth 1) are accepted
		const sequential = Array.from({ length: 18 }, (_, i) => `(BTCUSD + ${i + 1})`).join(' + ');
		expect(resolveChartExpression(sequential, CATALOG).ok).toBe(true);

		// 17 nested levels are rejected with span pointing to the 17th "("
		const depth17 = `${'('.repeat(17)}BTCUSD * 2${')'.repeat(17)}`;
		const fail17 = resolveChartExpression(depth17, CATALOG);
		expect(fail17.ok).toBe(false);
		if (!fail17.ok) {
			expect(fail17.error.code).toBe('limit_exceeded');
			expect(fail17.error.message).toContain('16');
			expect(fail17.error.start).toBe(16);
			expect(fail17.error.end).toBe(17);
		}

		expect(
			parseResolvedExpression(`${'('.repeat(17)}KRAKEN:BTC/USD * 2${')'.repeat(17)}`)
		).toBeNull();
	});

	it('accepts up to 10 distinct Instruments (deduplicating repeats, counting Exchanges separately) and rejects 11', () => {
		const largeCatalog: Instrument[] = [
			...CATALOG,
			makeStock('NASDAQ', 'MSFT', 'Microsoft Corp.'),
			makeStock('NASDAQ', 'GOOG', 'Alphabet Inc.'),
			makeStock('NASDAQ', 'AMZN', 'Amazon.com Inc.'),
			makeStock('NASDAQ', 'META', 'Meta Platforms Inc.'),
			makeStock('NASDAQ', 'TSLA', 'Tesla Inc.')
		];

		// 10 distinct Instruments (including KRAKEN:BTC/USDT and OKX:BTC/USDT as 2 distinct) + repeats
		const tenDistinctWithRepeats =
			'BTCUSD + KRAKEN:BTCUSDT + OKX:BTCUSDT + ETHUSD + AAPL + NVDA + BRK.B + MSFT + GOOG + AMZN + AAPL + BTCUSD';
		const ok10 = resolveChartExpression(tenDistinctWithRepeats, largeCatalog);
		expect(ok10.ok).toBe(true);
		if (!ok10.ok) return;
		expect(ok10.value.instruments).toHaveLength(10);
		expect(ok10.value.instruments).toContain('KRAKEN:BTC/USDT');
		expect(ok10.value.instruments).toContain('OKX:BTC/USDT');
		expect(isValidChartSelection(ok10.value.canonical)).toBe(true);

		// 11th distinct Instrument is rejected with span pointing to the 11th Instrument
		const elevenDistinct = `${tenDistinctWithRepeats} + META`;
		const fail11 = resolveChartExpression(elevenDistinct, largeCatalog);
		expect(fail11.ok).toBe(false);
		if (!fail11.ok) {
			expect(fail11.error.code).toBe('limit_exceeded');
			expect(fail11.error.message).toContain('10');
			expect(fail11.error.token).toBe('META');
			expect(elevenDistinct.slice(fail11.error.start, fail11.error.end)).toBe('META');
		}

		// Canonical expression with 11 distinct Instruments is rejected by parseResolvedExpression
		const elevenCanonical = [
			'KRAKEN:BTC/USD',
			'KRAKEN:BTC/USDT',
			'OKX:BTC/USDT',
			'KRAKEN:ETH/USD',
			'NASDAQ:AAPL',
			'NASDAQ:NVDA',
			'NYSE:BRK.B',
			'NASDAQ:MSFT',
			'NASDAQ:GOOG',
			'NASDAQ:AMZN',
			'NASDAQ:META'
		].join(' + ');
		expect(parseResolvedExpression(elevenCanonical)).toBeNull();
		expect(isValidChartSelection(elevenCanonical)).toBe(false);
	});
});
