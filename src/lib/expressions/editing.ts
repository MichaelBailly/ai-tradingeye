import { parseInstrumentId, type Instrument } from '#lib/types/market.ts';
import { formatExpressionAst, parseResolvedExpression } from './identity.ts';
import { scanDraftExpressionTokens } from './parser.ts';
import { compactInstrumentSymbol, matchInstrumentOperand } from './resolve.ts';

export interface OperandSpan {
	query: string;
	start: number;
	end: number;
	isNumber: boolean;
}

export function extractOperandAtCursor(draft: string, cursor: number): OperandSpan {
	const clamped = Math.max(0, Math.min(cursor, draft.length));
	const tokens = scanDraftExpressionTokens(draft);

	for (const token of tokens) {
		if (token.kind !== 'number' && token.kind !== 'identifier') continue;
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

export function formatInsertedOperand(
	instrument: Instrument,
	instruments: readonly Instrument[],
	existingToken = ''
): string {
	if (existingToken.includes(':')) {
		return instrument.id;
	}
	const compact = compactInstrumentSymbol(instrument);
	const matches = matchInstrumentOperand(compact, instruments);
	if (matches.length === 1 && matches[0].id === instrument.id) {
		return compact;
	}
	return instrument.id;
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

	return formatExpressionAst(parsed.ast, (id) =>
		compactIdForHeader(id, instruments, symbolExchanges)
	);
}
