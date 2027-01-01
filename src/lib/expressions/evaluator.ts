import type { Candle } from '#lib/types/market.ts';
import type { ResolvedExpressionNode } from './types.ts';

interface Interval {
	min: number;
	max: number;
}

function evalScalar(node: ResolvedExpressionNode, prices: Record<string, number>): number | null {
	switch (node.type) {
		case 'number':
			return node.value;
		case 'instrument': {
			const value = prices[node.id];
			return value !== undefined && Number.isFinite(value) ? value : null;
		}
		case 'unary': {
			const inner = evalScalar(node.operand, prices);
			return inner === null ? null : -inner;
		}
		case 'binary': {
			const left = evalScalar(node.left, prices);
			const right = evalScalar(node.right, prices);
			if (left === null || right === null) return null;
			switch (node.operator) {
				case '+':
					return left + right;
				case '-':
					return left - right;
				case '*':
					return left * right;
				case '/':
					if (right === 0) return null;
					return left / right;
			}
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
): Interval | null {
	switch (node.type) {
		case 'number':
			return { min: node.value, max: node.value };
		case 'instrument': {
			const range = ranges[node.id];
			if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return null;
			return range;
		}
		case 'unary': {
			const inner = evalInterval(node.operand, ranges);
			if (!inner) return null;
			return { min: -inner.max, max: -inner.min };
		}
		case 'binary': {
			const left = evalInterval(node.left, ranges);
			const right = evalInterval(node.right, ranges);
			if (!left || !right) return null;

			switch (node.operator) {
				case '+':
					return { min: left.min + right.min, max: left.max + right.max };
				case '-':
					if (areSameNode(node.left, node.right)) {
						return { min: 0, max: 0 };
					}
					return { min: left.min - right.max, max: left.max - right.min };
				case '*': {
					const products = [
						left.min * right.min,
						left.min * right.max,
						left.max * right.min,
						left.max * right.max
					];
					return { min: Math.min(...products), max: Math.max(...products) };
				}
				case '/': {
					if (right.min <= 0 && right.max >= 0) return null;
					if (areSameNode(node.left, node.right)) {
						return { min: 1, max: 1 };
					}
					const quotients = [
						left.min / right.min,
						left.min / right.max,
						left.max / right.min,
						left.max / right.max
					];
					return { min: Math.min(...quotients), max: Math.max(...quotients) };
				}
			}
		}
	}
}

function normalizeZero(value: number): number {
	return Object.is(value, -0) ? 0 : value;
}

/**
 * Evaluates a resolved Chart Expression against constituent Candles for a single
 * shared period. Returns null when the expression is undefined for that period
 * (for example, a denominator interval containing zero).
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
		open === null ||
		close === null ||
		bounds === null ||
		!Number.isFinite(open) ||
		!Number.isFinite(close) ||
		!Number.isFinite(bounds.min) ||
		!Number.isFinite(bounds.max)
	) {
		return null;
	}

	return {
		openTime,
		open: normalizeZero(open),
		high: normalizeZero(bounds.max),
		low: normalizeZero(bounds.min),
		close: normalizeZero(close),
		volume: 0,
		isClosed
	};
}
