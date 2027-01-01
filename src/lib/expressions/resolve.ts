import { normalizeInstrumentParam, type Instrument } from '#lib/types/market.ts';
import { collectExpressionInstruments, formatCanonicalExpression } from './identity.ts';
import { parseExpression } from './parser.ts';
import {
	MAX_EXPRESSION_INSTRUMENTS,
	type ExpressionError,
	type ExpressionResult,
	type ParsedExpressionNode,
	type ResolvedExpression,
	type ResolvedExpressionNode
} from './types.ts';

function normalizeSymbolAlias(raw: string): string {
	return raw
		.trim()
		.toUpperCase()
		.replace(/\bXBT\b/g, 'BTC');
}

export function compactInstrumentSymbol(instrument: Instrument): string {
	if (instrument.base && instrument.quote) {
		return `${instrument.base}${instrument.quote}`.toUpperCase();
	}
	return instrument.symbol.toUpperCase();
}

export function matchInstrumentOperand(
	rawToken: string,
	instruments: readonly Instrument[]
): Instrument[] {
	const aliased = normalizeSymbolAlias(rawToken);
	if (!aliased || /^[/-]|[/-]$/.test(aliased)) {
		return [];
	}
	if (aliased.includes(':')) {
		const normalizedId = normalizeInstrumentParam(aliased);
		const colonIdx = aliased.indexOf(':');
		const exchange = aliased.slice(0, colonIdx);
		const rawSymbol = aliased.slice(colonIdx + 1);
		if (!rawSymbol || /^[/-]|[/-]$/.test(rawSymbol)) {
			return [];
		}
		const compactTarget = rawSymbol.replace(/[-/]/g, '');

		return instruments.filter((item) => {
			if (item.exchange !== exchange) return false;
			if (item.id.toUpperCase() === normalizedId) return true;
			if (item.symbol.toUpperCase() === rawSymbol) return true;
			return compactInstrumentSymbol(item) === compactTarget;
		});
	}

	const slashForm = aliased.replace(/-/g, '/');
	const compactTarget = aliased.replace(/[-/]/g, '');

	return instruments.filter((item) => {
		const symbol = item.symbol.toUpperCase();
		if (symbol === aliased || symbol === slashForm) return true;
		return compactInstrumentSymbol(item) === compactTarget;
	});
}

/**
 * Returns true when a switcher query should be evaluated as a Chart Expression
 * rather than a plain single-Instrument search.
 */
export function isExpressionDraft(query: string, instruments: readonly Instrument[]): boolean {
	const trimmed = query.trim();
	if (!trimmed) return false;

	// Unambiguous arithmetic characters or leading unary minus
	if (/[+*()]/.test(trimmed) || trimmed.startsWith('-')) {
		return true;
	}

	// Pure numeric literal (constant-only, which must be rejected as an expression)
	if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
		return true;
	}

	// Subtraction or division: preserve plain Instrument searches like BTC/USD, BTC-USD, KRAKEN:BTC/USD
	if (/[/-]/.test(trimmed)) {
		// If it matches a plain Instrument directly (e.g. BTC/USD, BTC-USD, KRAKEN:BTC/USD), keep plain search
		if (matchInstrumentOperand(trimmed, instruments).length > 0) {
			return false;
		}
		// Whitespace around operator or right side is a number (e.g. "BTCUSD / 2", "AAPL/2", "AAPL - 10")
		if (/\s[/-]|[/-]\s|[/-]\s*\d/.test(trimmed)) {
			return true;
		}
		// Check if it's a prefix of any Instrument symbol/id (e.g. "BTC/", "BTC-", "BTC/U", "KRAKEN:BTC/")
		const upper = normalizeSymbolAlias(trimmed).replace(/-/g, '/');
		const matchesPrefix = instruments.some(
			(item) =>
				item.symbol.toUpperCase().startsWith(upper) || item.id.toUpperCase().startsWith(upper)
		);
		return !matchesPrefix;
	}

	return false;
}

export function resolveChartExpression(
	raw: string,
	instruments: readonly Instrument[]
): ExpressionResult<ResolvedExpression> {
	const parsed = parseExpression(raw);
	if (!parsed.ok) return parsed;

	const seenInstruments = new Set<string>();
	const overflow: { node: { start: number; end: number; raw: string } | null } = { node: null };

	function resolveNode(node: ParsedExpressionNode): ExpressionResult<ResolvedExpressionNode> {
		switch (node.type) {
			case 'number':
				return { ok: true, value: { type: 'number', value: node.value } };
			case 'instrument': {
				const matches = matchInstrumentOperand(node.raw, instruments);
				if (matches.length === 0) {
					return {
						ok: false,
						error: {
							code: 'unknown_instrument',
							message: `Unknown Instrument "${node.raw}".`,
							start: node.start,
							end: node.end,
							token: node.raw
						}
					};
				}
				if (matches.length > 1) {
					const exchanges = matches.map((m) => m.id).join(', ');
					return {
						ok: false,
						error: {
							code: 'ambiguous_instrument',
							message: `"${node.raw}" matches multiple Exchanges (${exchanges}). Qualify with an Exchange.`,
							start: node.start,
							end: node.end,
							token: node.raw,
							candidates: matches
						}
					};
				}
				const resolvedId = matches[0].id;
				if (!seenInstruments.has(resolvedId)) {
					seenInstruments.add(resolvedId);
					if (seenInstruments.size > MAX_EXPRESSION_INSTRUMENTS && overflow.node === null) {
						overflow.node = { start: node.start, end: node.end, raw: node.raw };
					}
				}
				return { ok: true, value: { type: 'instrument', id: resolvedId } };
			}
			case 'unary': {
				const operand = resolveNode(node.operand);
				if (!operand.ok) return operand;
				return { ok: true, value: { type: 'unary', operator: '-', operand: operand.value } };
			}
			case 'binary': {
				const left = resolveNode(node.left);
				if (!left.ok) return left;
				const right = resolveNode(node.right);
				if (!right.ok) return right;
				return {
					ok: true,
					value: {
						type: 'binary',
						operator: node.operator,
						left: left.value,
						right: right.value
					}
				};
			}
		}
	}

	const resolved = resolveNode(parsed.value);
	if (!resolved.ok) return resolved;

	const distinctInstruments = collectExpressionInstruments(resolved.value);
	if (distinctInstruments.length > MAX_EXPRESSION_INSTRUMENTS) {
		const error: ExpressionError = {
			code: 'limit_exceeded',
			message: `Expressions can include at most ${MAX_EXPRESSION_INSTRUMENTS} distinct Instruments.`,
			start: overflow.node?.start,
			end: overflow.node?.end,
			token: overflow.node?.raw
		};
		return { ok: false, error };
	}

	return {
		ok: true,
		value: {
			ast: resolved.value,
			canonical: formatCanonicalExpression(resolved.value),
			instruments: distinctInstruments
		}
	};
}
