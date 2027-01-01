import type { Candle } from '#lib/types/market.ts';
import type { ResolvedExpressionNode } from './types.ts';

interface Interval {
	min: number;
	max: number;
}

type EvalFailure = 'missing' | 'division_by_zero' | 'non_finite';

type ScalarResult = { ok: true; value: number } | { ok: false; reason: EvalFailure };
type IntervalResult = { ok: true; value: Interval } | { ok: false; reason: EvalFailure };

export const DENOMINATOR_ZERO_GAP_REASON = 'Denominator range includes zero';
export const NON_FINITE_GAP_REASON = 'Calculation result is not finite';

function evalScalar(node: ResolvedExpressionNode, prices: Record<string, number>): ScalarResult {
	switch (node.type) {
		case 'number':
			return { ok: true, value: node.value };
		case 'instrument': {
			const value = prices[node.id];
			if (value === undefined) return { ok: false, reason: 'missing' };
			return Number.isFinite(value) ? { ok: true, value } : { ok: false, reason: 'non_finite' };
		}
		case 'unary': {
			const inner = evalScalar(node.operand, prices);
			return inner.ok ? { ok: true, value: -inner.value } : inner;
		}
		case 'binary': {
			const left = evalScalar(node.left, prices);
			if (!left.ok) return left;
			const right = evalScalar(node.right, prices);
			if (!right.ok) return right;
			let value: number;
			switch (node.operator) {
				case '+':
					value = left.value + right.value;
					break;
				case '-':
					value = left.value - right.value;
					break;
				case '*':
					value = left.value * right.value;
					break;
				case '/':
					if (right.value === 0) return { ok: false, reason: 'division_by_zero' };
					value = left.value / right.value;
					break;
			}
			return Number.isFinite(value) ? { ok: true, value } : { ok: false, reason: 'non_finite' };
		}
	}
}

function areSameNode(a: ResolvedExpressionNode, b: ResolvedExpressionNode): boolean {
	if (a.type !== b.type) return false;
	switch (a.type) {
		case 'number':
			return a.value === (b as typeof a).value;
		case 'instrument':
			return a.id === (b as typeof a).id;
		case 'unary':
			return (
				a.operator === (b as typeof a).operator && areSameNode(a.operand, (b as typeof a).operand)
			);
		case 'binary': {
			const other = b as typeof a;
			return (
				a.operator === other.operator &&
				areSameNode(a.left, other.left) &&
				areSameNode(a.right, other.right)
			);
		}
	}
}

function evalInterval(
	node: ResolvedExpressionNode,
	ranges: Record<string, Interval>
): IntervalResult {
	switch (node.type) {
		case 'number':
			return { ok: true, value: { min: node.value, max: node.value } };
		case 'instrument': {
			const range = ranges[node.id];
			if (!range) return { ok: false, reason: 'missing' };
			if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
				return { ok: false, reason: 'non_finite' };
			}
			return { ok: true, value: range };
		}
		case 'unary': {
			const inner = evalInterval(node.operand, ranges);
			if (!inner.ok) return inner;
			return { ok: true, value: { min: -inner.value.max, max: -inner.value.min } };
		}
		case 'binary': {
			const left = evalInterval(node.left, ranges);
			if (!left.ok) return left;
			const right = evalInterval(node.right, ranges);
			if (!right.ok) return right;

			let result: Interval;
			switch (node.operator) {
				case '+':
					result = { min: left.value.min + right.value.min, max: left.value.max + right.value.max };
					break;
				case '-':
					if (areSameNode(node.left, node.right)) {
						return { ok: true, value: { min: 0, max: 0 } };
					}
					result = { min: left.value.min - right.value.max, max: left.value.max - right.value.min };
					break;
				case '*': {
					const products = [
						left.value.min * right.value.min,
						left.value.min * right.value.max,
						left.value.max * right.value.min,
						left.value.max * right.value.max
					];
					result = { min: Math.min(...products), max: Math.max(...products) };
					break;
				}
				case '/': {
					if (right.value.min <= 0 && right.value.max >= 0) {
						return { ok: false, reason: 'division_by_zero' };
					}
					if (areSameNode(node.left, node.right)) {
						return { ok: true, value: { min: 1, max: 1 } };
					}
					const quotients = [
						left.value.min / right.value.min,
						left.value.min / right.value.max,
						left.value.max / right.value.min,
						left.value.max / right.value.max
					];
					result = { min: Math.min(...quotients), max: Math.max(...quotients) };
					break;
				}
			}
			return Number.isFinite(result.min) && Number.isFinite(result.max)
				? { ok: true, value: result }
				: { ok: false, reason: 'non_finite' };
		}
	}
}

function normalizeZero(value: number): number {
	return Object.is(value, -0) ? 0 : value;
}

function createGapCandle(openTime: number, isClosed: boolean, reason: EvalFailure): Candle {
	return {
		openTime,
		open: Number.NaN,
		high: Number.NaN,
		low: Number.NaN,
		close: Number.NaN,
		volume: 0,
		isClosed,
		gapReason: reason === 'division_by_zero' ? DENOMINATOR_ZERO_GAP_REASON : NON_FINITE_GAP_REASON
	};
}

/**
 * Evaluates a resolved Chart Expression against constituent Candles for a single
 * shared period. Returns null when a required constituent Candle is missing, and
 * returns a gap Candle with `gapReason` when all constituents exist but the
 * calculation is undefined (for example, a denominator interval containing zero).
 */
export function evaluateExpressionCandle(
	ast: ResolvedExpressionNode,
	constituents: Record<string, Candle>,
	openTimeOverride?: number
): Candle | null {
	const entries = Object.entries(constituents);
	if (entries.length === 0) return null;

	const opens: Record<string, number> = {};
	const closes: Record<string, number> = {};
	const ranges: Record<string, Interval> = {};

	const openTime = openTimeOverride ?? entries[0][1].openTime;
	let isClosed = true;

	for (const [id, candle] of entries) {
		opens[id] = candle.open;
		closes[id] = candle.close;
		ranges[id] = { min: candle.low, max: candle.high };
		if (!candle.isClosed) isClosed = false;
	}

	const open = evalScalar(ast, opens);
	const close = evalScalar(ast, closes);
	const bounds = evalInterval(ast, ranges);

	if (
		(!open.ok && open.reason === 'missing') ||
		(!close.ok && close.reason === 'missing') ||
		(!bounds.ok && bounds.reason === 'missing')
	) {
		return null;
	}

	if (!bounds.ok) {
		return createGapCandle(openTime, isClosed, bounds.reason);
	}
	if (!open.ok) {
		return createGapCandle(openTime, isClosed, open.reason);
	}
	if (!close.ok) {
		return createGapCandle(openTime, isClosed, close.reason);
	}

	return {
		openTime,
		open: normalizeZero(open.value),
		high: normalizeZero(bounds.value.max),
		low: normalizeZero(bounds.value.min),
		close: normalizeZero(close.value),
		volume: 0,
		isClosed
	};
}
