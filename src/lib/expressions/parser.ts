import { ALPACA_US_EQUITY_EXCHANGES } from '#lib/types/market.ts';
import {
	MAX_EXPRESSION_LENGTH,
	MAX_EXPRESSION_PAREN_DEPTH,
	type BinaryOperator,
	type ExpressionError,
	type ExpressionResult,
	type ParsedExpressionNode
} from './types.ts';

const EQUITY_EXCHANGES = new Set<string>(ALPACA_US_EQUITY_EXCHANGES);

const COMPACT_CRYPTO_PAIR_RE =
	/^[A-Z0-9]{3,}(?:USDT|USDC|USD|EUR|GBP|JPY|CAD|AUD|CHF|BTC|XBT|ETH)$/;

export type ExpressionTokenKind =
	| 'number'
	| 'identifier'
	| 'operator'
	| 'lparen'
	| 'rparen'
	| 'other'
	| 'eof';

export interface ExpressionToken {
	kind: ExpressionTokenKind;
	value: string;
	start: number;
	end: number;
}

function isDigit(ch: string): boolean {
	return ch >= '0' && ch <= '9';
}

function isAlpha(ch: string): boolean {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isIdentChar(ch: string): boolean {
	return isAlpha(ch) || isDigit(ch) || ch === '.';
}

function fail(
	code: ExpressionError['code'],
	message: string,
	start?: number,
	end?: number
): ExpressionResult<never> {
	return { ok: false, error: { code, message, start, end } };
}

function scanTokens(
	input: string,
	options: { faultTolerant: boolean; maxLength?: number }
): ExpressionResult<ExpressionToken[]> {
	const { faultTolerant, maxLength } = options;
	if (!faultTolerant && maxLength !== undefined && input.length > maxLength) {
		return fail(
			'limit_exceeded',
			`Expression exceeds the maximum length of ${MAX_EXPRESSION_LENGTH} characters.`,
			MAX_EXPRESSION_LENGTH,
			input.length
		);
	}

	const tokens: ExpressionToken[] = [];
	let i = 0;

	while (i < input.length) {
		const ch = input[i];

		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
			i++;
			continue;
		}

		if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
			tokens.push({ kind: 'operator', value: ch, start: i, end: i + 1 });
			i++;
			continue;
		}

		if (ch === '(') {
			tokens.push({ kind: 'lparen', value: '(', start: i, end: i + 1 });
			i++;
			continue;
		}

		if (ch === ')') {
			tokens.push({ kind: 'rparen', value: ')', start: i, end: i + 1 });
			i++;
			continue;
		}

		// Number or identifier starting with a digit (e.g. 1.5, .5, or 1INCHUSD)
		if (isDigit(ch) || (ch === '.' && i + 1 < input.length && isDigit(input[i + 1]))) {
			const start = i;
			let hasDot = false;
			while (i < input.length && (isDigit(input[i]) || input[i] === '.')) {
				if (input[i] === '.') {
					if (hasDot && !faultTolerant) {
						return fail('syntax', 'Invalid number literal.', start, i + 1);
					}
					hasDot = true;
				}
				i++;
			}
			// If immediately followed by letters and no dot was seen, treat as identifier (e.g. 1INCHUSD)
			if (!hasDot && i < input.length && isAlpha(input[i])) {
				while (i < input.length && isIdentChar(input[i])) {
					i++;
				}
				tokens.push({ kind: 'identifier', value: input.slice(start, i), start, end: i });
				continue;
			}
			if (!faultTolerant && i < input.length && isAlpha(input[i])) {
				return fail('syntax', 'Invalid number literal.', start, i + 1);
			}
			tokens.push({ kind: 'number', value: input.slice(start, i), start, end: i });
			continue;
		}

		// Identifier (possibly exchange-qualified: EXCHANGE:SYMBOL or CRYPTO_EXCHANGE:BASE/QUOTE)
		if (isAlpha(ch)) {
			const start = i;
			while (i < input.length && isIdentChar(input[i])) {
				i++;
			}
			if (i < input.length && input[i] === ':') {
				const exchange = input.slice(start, i).toUpperCase();
				i++; // consume ':'
				const symStart = i;
				while (i < input.length && isIdentChar(input[i])) {
					i++;
				}
				if (!faultTolerant && i === symStart) {
					return fail('syntax', 'Expected Instrument symbol after ":".', start, i);
				}
				const baseSymbol = input.slice(symStart, i).toUpperCase();
				// For non-equity exchanges (e.g. KRAKEN:BTC/USD or OKX:BTC-USDT), consume a single
				// /QUOTE or -QUOTE when the base is not already a compact crypto Pair (e.g. BTCUSD)
				// and the quote segment is not itself a compact Pair or followed by ':'.
				if (
					i > symStart &&
					!EQUITY_EXCHANGES.has(exchange) &&
					!COMPACT_CRYPTO_PAIR_RE.test(baseSymbol) &&
					i < input.length &&
					(input[i] === '/' || input[i] === '-')
				) {
					const sepIndex = i;
					let j = sepIndex + 1;
					if (j >= input.length) {
						if (faultTolerant) {
							i = j;
						}
					} else if (isAlpha(input[j])) {
						while (j < input.length && (isAlpha(input[j]) || isDigit(input[j]))) {
							j++;
						}
						const quoteCandidate = input.slice(sepIndex + 1, j).toUpperCase();
						if (
							(j >= input.length || input[j] !== ':') &&
							!COMPACT_CRYPTO_PAIR_RE.test(quoteCandidate)
						) {
							i = j;
						}
					}
				}
			}
			tokens.push({ kind: 'identifier', value: input.slice(start, i), start, end: i });
			continue;
		}

		if (faultTolerant) {
			tokens.push({ kind: 'other', value: ch, start: i, end: i + 1 });
			i++;
			continue;
		}

		return fail('syntax', `Unexpected character "${ch}".`, i, i + 1);
	}

	if (!faultTolerant) {
		tokens.push({ kind: 'eof', value: '', start: input.length, end: input.length });
	}
	return { ok: true, value: tokens };
}

/**
 * Fault-tolerant lexical scan for cursor-aware operand extraction.
 * Shares exact token boundary rules with parseExpression while tolerating partial drafts
 * such as "AAPL / KRAKEN:" or "KRAKEN:BTC/".
 */
export function scanDraftExpressionTokens(input: string): ExpressionToken[] {
	const result = scanTokens(input, { faultTolerant: true });
	return result.ok ? result.value : [];
}

function tokenize(input: string, maxLength: number): ExpressionResult<ExpressionToken[]> {
	return scanTokens(input, { faultTolerant: false, maxLength });
}

export function evaluateConstantSubtree(node: ParsedExpressionNode): number | null {
	switch (node.type) {
		case 'number':
			return node.value;
		case 'instrument':
			return null;
		case 'unary': {
			const inner = evaluateConstantSubtree(node.operand);
			return inner === null ? null : -inner;
		}
		case 'binary': {
			const left = evaluateConstantSubtree(node.left);
			const right = evaluateConstantSubtree(node.right);
			if (left === null || right === null) return null;
			switch (node.operator) {
				case '+':
					return left + right;
				case '-':
					return left - right;
				case '*':
					return left * right;
				case '/':
					return right === 0 ? Number.NaN : left / right;
			}
		}
	}
}

function validateAst(node: ParsedExpressionNode): ExpressionError | null {
	let hasInstrument = false;

	function walk(current: ParsedExpressionNode): ExpressionError | null {
		switch (current.type) {
			case 'number':
				return null;
			case 'instrument':
				hasInstrument = true;
				return null;
			case 'unary':
				return walk(current.operand);
			case 'binary': {
				const leftErr = walk(current.left);
				if (leftErr) return leftErr;
				const rightErr = walk(current.right);
				if (rightErr) return rightErr;
				if (current.operator === '/') {
					const constDenom = evaluateConstantSubtree(current.right);
					if (constDenom !== null && (constDenom === 0 || !Number.isFinite(constDenom))) {
						return {
							code: 'division_by_zero',
							message: 'Division by zero is not allowed.',
							start: current.right.start,
							end: current.right.end
						};
					}
				}
				return null;
			}
		}
	}

	const err = walk(node);
	if (err) return err;
	if (!hasInstrument) {
		return {
			code: 'constant_only',
			message: 'Expression must include at least one Instrument.',
			start: node.start,
			end: node.end
		};
	}
	return null;
}

export function parseExpression(
	raw: string,
	options?: { maxLength?: number }
): ExpressionResult<ParsedExpressionNode> {
	const trimmed = raw.trim();
	if (!trimmed) {
		return fail('syntax', 'Enter an Instrument or Chart Expression.', 0, 0);
	}

	const maxLength = options?.maxLength ?? MAX_EXPRESSION_LENGTH;
	const tokenized = tokenize(raw, maxLength);
	if (!tokenized.ok) return tokenized;

	const tokens = tokenized.value;
	let pos = 0;
	let parenDepth = 0;

	function peek(): ExpressionToken {
		return tokens[pos];
	}

	function consume(): ExpressionToken {
		return tokens[pos++];
	}

	function parseAddSub(): ExpressionResult<ParsedExpressionNode> {
		const leftResult = parseMulDiv();
		if (!leftResult.ok) return leftResult;
		let left = leftResult.value;

		while (peek().kind === 'operator' && (peek().value === '+' || peek().value === '-')) {
			const op = consume().value as BinaryOperator;
			const rightResult = parseMulDiv();
			if (!rightResult.ok) return rightResult;
			left = {
				type: 'binary',
				operator: op,
				left,
				right: rightResult.value,
				start: left.start,
				end: rightResult.value.end
			};
		}

		return { ok: true, value: left };
	}

	function parseMulDiv(): ExpressionResult<ParsedExpressionNode> {
		const leftResult = parseUnary();
		if (!leftResult.ok) return leftResult;
		let left = leftResult.value;

		while (peek().kind === 'operator' && (peek().value === '*' || peek().value === '/')) {
			const op = consume().value as BinaryOperator;
			const rightResult = parseUnary();
			if (!rightResult.ok) return rightResult;
			left = {
				type: 'binary',
				operator: op,
				left,
				right: rightResult.value,
				start: left.start,
				end: rightResult.value.end
			};
		}

		return { ok: true, value: left };
	}

	function parseUnary(): ExpressionResult<ParsedExpressionNode> {
		if (peek().kind === 'operator' && peek().value === '-') {
			const minus = consume();
			const operandResult = parseUnary();
			if (!operandResult.ok) return operandResult;
			return {
				ok: true,
				value: {
					type: 'unary',
					operator: '-',
					operand: operandResult.value,
					start: minus.start,
					end: operandResult.value.end
				}
			};
		}
		return parsePrimary();
	}

	function parsePrimary(): ExpressionResult<ParsedExpressionNode> {
		const token = peek();

		if (token.kind === 'number') {
			consume();
			const value = Number(token.value);
			if (!Number.isFinite(value)) {
				return fail('syntax', `Invalid number "${token.value}".`, token.start, token.end);
			}
			return {
				ok: true,
				value: {
					type: 'number',
					value,
					raw: token.value,
					start: token.start,
					end: token.end
				}
			};
		}

		if (token.kind === 'identifier') {
			consume();
			return {
				ok: true,
				value: {
					type: 'instrument',
					raw: token.value,
					start: token.start,
					end: token.end
				}
			};
		}

		if (token.kind === 'lparen') {
			const openParen = consume();
			parenDepth++;
			if (parenDepth > MAX_EXPRESSION_PAREN_DEPTH) {
				return fail(
					'limit_exceeded',
					`Parentheses cannot be nested more than ${MAX_EXPRESSION_PAREN_DEPTH} levels deep.`,
					openParen.start,
					openParen.end
				);
			}
			const inner = parseAddSub();
			if (!inner.ok) return inner;
			if (peek().kind !== 'rparen') {
				return fail('syntax', 'Expected closing parenthesis ")".', openParen.start, peek().end);
			}
			consume();
			parenDepth--;
			return inner;
		}

		if (token.kind === 'eof') {
			return fail('syntax', 'Unexpected end of expression.', token.start, token.end);
		}

		return fail('syntax', `Unexpected token "${token.value}".`, token.start, token.end);
	}

	const parsed = parseAddSub();
	if (!parsed.ok) return parsed;

	if (peek().kind !== 'eof') {
		const extra = peek();
		return fail('syntax', `Unexpected token "${extra.value}".`, extra.start, extra.end);
	}

	const validationError = validateAst(parsed.value);
	if (validationError) {
		return { ok: false, error: validationError };
	}

	return parsed;
}
