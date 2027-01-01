import {
	ALPACA_US_EQUITY_EXCHANGES,
	parseInstrumentId,
	type Instrument
} from '#lib/types/market.ts';
import { parseResolvedExpression } from './identity.ts';
import { matchInstrumentOperand } from './resolve.ts';
import type { ResolvedExpressionNode } from './types.ts';

const EQUITY_EXCHANGES = new Set<string>(ALPACA_US_EQUITY_EXCHANGES);

export interface OperandSpan {
	query: string;
	start: number;
	end: number;
	isNumber: boolean;
}

interface DraftToken {
	kind: 'number' | 'identifier' | 'other';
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

/**
 * Fault-tolerant lexical scan for cursor-aware operand extraction.
 * Mirrors parser.ts token boundaries (including Exchange-qualified crypto pairs
 * like KRAKEN:BTC/USDT and dotted Tickers like BRK.B) while tolerating partial drafts
 * such as "AAPL / KRAKEN:" or "KRAKEN:BTC/".
 */
function scanDraftTokens(input: string): DraftToken[] {
	const tokens: DraftToken[] = [];
	let i = 0;

	while (i < input.length) {
		const ch = input[i];

		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
			i++;
			continue;
		}

		if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
			tokens.push({ kind: 'other', start: i, end: i + 1 });
			i++;
			continue;
		}

		if (isDigit(ch) || (ch === '.' && i + 1 < input.length && isDigit(input[i + 1]))) {
			const start = i;
			let hasDot = false;
			while (i < input.length && (isDigit(input[i]) || input[i] === '.')) {
				if (input[i] === '.') hasDot = true;
				i++;
			}
			if (!hasDot && i < input.length && isAlpha(input[i])) {
				while (i < input.length && isIdentChar(input[i])) {
					i++;
				}
				tokens.push({ kind: 'identifier', start, end: i });
				continue;
			}
			tokens.push({ kind: 'number', start, end: i });
			continue;
		}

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
				// For non-equity exchanges, keep /QUOTE or -QUOTE attached (including trailing / or - while typing)
				if (
					i > symStart &&
					!EQUITY_EXCHANGES.has(exchange) &&
					i < input.length &&
					(input[i] === '/' || input[i] === '-')
				) {
					const sepIndex = i;
					let j = sepIndex + 1;
					if (j >= input.length) {
						i = j;
					} else if (isAlpha(input[j])) {
						while (j < input.length && (isAlpha(input[j]) || isDigit(input[j]))) {
							j++;
						}
						if (j >= input.length || input[j] !== ':') {
							i = j;
						}
					}
				}
			}
			tokens.push({ kind: 'identifier', start, end: i });
			continue;
		}

		tokens.push({ kind: 'other', start: i, end: i + 1 });
		i++;
	}

	return tokens;
}

export function extractOperandAtCursor(draft: string, cursor: number): OperandSpan {
	const clamped = Math.max(0, Math.min(cursor, draft.length));
	const tokens = scanDraftTokens(draft);

	for (const token of tokens) {
		if (token.kind === 'other') continue;
		if (clamped >= token.start && clamped <= token.end) {
			return {
				query: draft.slice(token.start, token.end),
				start: token.start,
				end: token.end,
				isNumber: token.kind === 'number'
			};
		}
	}

	return {
		query: '',
		start: clamped,
		end: clamped,
		isNumber: false
	};
}

export function replaceOperandAtCursor(
	draft: string,
	span: { start: number; end: number },
	replacement: string
): { text: string; cursor: number } {
	const start = Math.max(0, Math.min(span.start, draft.length));
	const end = Math.max(start, Math.min(span.end, draft.length));
	const text = `${draft.slice(0, start)}${replacement}${draft.slice(end)}`;
	return {
		text,
		cursor: start + replacement.length
	};
}

function compactSymbolOf(instrument: Instrument): string {
	if (instrument.base && instrument.quote) {
		return `${instrument.base}${instrument.quote}`.toUpperCase();
	}
	return instrument.symbol.toUpperCase();
}

export function formatInsertedOperand(
	instrument: Instrument,
	instruments: readonly Instrument[],
	existingToken = ''
): string {
	if (existingToken.includes(':')) {
		return instrument.id;
	}
	const compact = compactSymbolOf(instrument);
	const matches = matchInstrumentOperand(compact, instruments);
	if (matches.length === 1 && matches[0].id === instrument.id) {
		return compact;
	}
	return instrument.id;
}

function precedence(node: ResolvedExpressionNode): number {
	switch (node.type) {
		case 'number':
		case 'instrument':
			return 4;
		case 'unary':
			return 3;
		case 'binary':
			return node.operator === '*' || node.operator === '/' ? 2 : 1;
	}
}

function compactIdForHeader(
	instrumentId: string,
	instruments: readonly Instrument[],
	expressionSymbolExchanges: Map<string, Set<string>>
): string {
	const parsed = parseInstrumentId(instrumentId);
	if (!parsed) return instrumentId;

	const compactSymbol = parsed.symbol.includes('/')
		? parsed.symbol.replace('/', '')
		: parsed.symbol;
	const usedExchanges = expressionSymbolExchanges.get(compactSymbol);
	const ambiguousInExpression = (usedExchanges?.size ?? 0) > 1;
	const catalogMatches =
		instruments.length > 0 ? matchInstrumentOperand(compactSymbol, instruments) : [];
	const uniqueInCatalog = catalogMatches.length === 1 && catalogMatches[0].id === instrumentId;

	if (!ambiguousInExpression && uniqueInCatalog) {
		return compactSymbol;
	}
	return `${parsed.exchange}:${compactSymbol}`;
}

function formatNodeCompact(
	node: ResolvedExpressionNode,
	instruments: readonly Instrument[],
	expressionSymbolExchanges: Map<string, Set<string>>
): string {
	switch (node.type) {
		case 'number':
			return Object.is(node.value, -0) ? '0' : String(node.value);
		case 'instrument':
			return compactIdForHeader(node.id, instruments, expressionSymbolExchanges);
		case 'unary': {
			const inner = formatNodeCompact(node.operand, instruments, expressionSymbolExchanges);
			return node.operand.type === 'binary' || node.operand.type === 'unary'
				? `-(${inner})`
				: `-${inner}`;
		}
		case 'binary': {
			const myPrec = precedence(node);
			const leftText = formatNodeCompact(node.left, instruments, expressionSymbolExchanges);
			const rightText = formatNodeCompact(node.right, instruments, expressionSymbolExchanges);
			const wrappedLeft = precedence(node.left) < myPrec ? `(${leftText})` : leftText;
			const wrappedRight = precedence(node.right) <= myPrec ? `(${rightText})` : rightText;
			return `${wrappedLeft} ${node.operator} ${wrappedRight}`;
		}
	}
}

/**
 * Formats a Chart Expression compactly for the switcher header, omitting Exchange
 * qualifiers for unambiguous Instruments while preserving them where needed.
 * Plain Instruments are returned unchanged.
 */
export function formatCompactExpression(
	selection: string,
	instruments: readonly Instrument[]
): string {
	const parsed = parseResolvedExpression(selection);
	if (!parsed) return selection;

	const symbolExchanges = new Map<string, Set<string>>();
	for (const id of parsed.instruments) {
		const parts = parseInstrumentId(id);
		if (!parts) continue;
		const compactSymbol = parts.symbol.includes('/') ? parts.symbol.replace('/', '') : parts.symbol;
		let set = symbolExchanges.get(compactSymbol);
		if (!set) {
			set = new Set();
			symbolExchanges.set(compactSymbol, set);
		}
		set.add(parts.exchange);
	}

	return formatNodeCompact(parsed.ast, instruments, symbolExchanges);
}
