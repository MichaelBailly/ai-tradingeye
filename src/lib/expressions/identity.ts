import { isValidInstrumentId, parseInstrumentId } from '#lib/types/market.ts';
import { parseExpression } from './parser.ts';
import {
	MAX_EXPRESSION_INSTRUMENTS,
	MAX_EXPRESSION_LENGTH,
	type ParsedExpressionNode,
	type ResolvedExpression,
	type ResolvedExpressionNode
} from './types.ts';

const MAX_CANONICAL_EXPRESSION_LENGTH = MAX_EXPRESSION_LENGTH * 4;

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

export function formatCanonicalExpression(node: ResolvedExpressionNode): string {
	switch (node.type) {
		case 'number':
			return Object.is(node.value, -0) ? '0' : String(node.value);
		case 'instrument':
			return node.id;
		case 'unary': {
			const inner = formatCanonicalExpression(node.operand);
			return node.operand.type === 'binary' || node.operand.type === 'unary'
				? `-(${inner})`
				: `-${inner}`;
		}
		case 'binary': {
			const myPrec = precedence(node);
			const leftText = formatCanonicalExpression(node.left);
			const rightText = formatCanonicalExpression(node.right);
			const wrappedLeft = precedence(node.left) < myPrec ? `(${leftText})` : leftText;
			const wrappedRight = precedence(node.right) <= myPrec ? `(${rightText})` : rightText;
			return `${wrappedLeft} ${node.operator} ${wrappedRight}`;
		}
	}
}

export function collectExpressionInstruments(node: ResolvedExpressionNode): string[] {
	const seen = new Set<string>();
	const ordered: string[] = [];

	function walk(current: ResolvedExpressionNode): void {
		switch (current.type) {
			case 'number':
				return;
			case 'instrument':
				if (!seen.has(current.id)) {
					seen.add(current.id);
					ordered.push(current.id);
				}
				return;
			case 'unary':
				walk(current.operand);
				return;
			case 'binary':
				walk(current.left);
				walk(current.right);
				return;
		}
	}

	walk(node);
	return ordered;
}

function toResolvedAst(node: ParsedExpressionNode): ResolvedExpressionNode | null {
	switch (node.type) {
		case 'number':
			return { type: 'number', value: node.value };
		case 'instrument': {
			const parsed = parseInstrumentId(node.raw);
			if (!parsed) return null;
			return { type: 'instrument', id: parsed.id };
		}
		case 'unary': {
			const operand = toResolvedAst(node.operand);
			if (!operand) return null;
			return { type: 'unary', operator: '-', operand };
		}
		case 'binary': {
			const left = toResolvedAst(node.left);
			const right = toResolvedAst(node.right);
			if (!left || !right) return null;
			return { type: 'binary', operator: node.operator, left, right };
		}
	}
}

function formatUnqualifiedCompact(node: ResolvedExpressionNode): string {
	switch (node.type) {
		case 'number':
			return Object.is(node.value, -0) ? '0' : String(node.value);
		case 'instrument': {
			const parsed = parseInstrumentId(node.id);
			if (!parsed) return node.id;
			return parsed.symbol.includes('/') ? parsed.symbol.replace('/', '') : parsed.symbol;
		}
		case 'unary': {
			const inner = formatUnqualifiedCompact(node.operand);
			return node.operand.type === 'binary' || node.operand.type === 'unary'
				? `-(${inner})`
				: `-${inner}`;
		}
		case 'binary': {
			const myPrec = precedence(node);
			const leftText = formatUnqualifiedCompact(node.left);
			const rightText = formatUnqualifiedCompact(node.right);
			const wrappedLeft = precedence(node.left) < myPrec ? `(${leftText})` : leftText;
			const wrappedRight = precedence(node.right) <= myPrec ? `(${rightText})` : rightText;
			return `${wrappedLeft} ${node.operator} ${wrappedRight}`;
		}
	}
}

/**
 * Parses an already Exchange-qualified Chart Expression string (such as a canonical
 * selection key). Returns null for plain Instruments or invalid expressions.
 */
export function parseResolvedExpression(selection: string): ResolvedExpression | null {
	if (isValidInstrumentId(selection)) return null;

	const parsed = parseExpression(selection, { maxLength: MAX_CANONICAL_EXPRESSION_LENGTH });
	if (!parsed.ok) return null;
	if (parsed.value.type === 'instrument') return null;

	const ast = toResolvedAst(parsed.value);
	if (!ast) return null;

	const instruments = collectExpressionInstruments(ast);
	if (instruments.length === 0 || instruments.length > MAX_EXPRESSION_INSTRUMENTS) return null;

	const canonical = formatCanonicalExpression(ast);
	if (selection.length > MAX_EXPRESSION_LENGTH) {
		if (selection !== canonical) return null;
		if (formatUnqualifiedCompact(ast).length > MAX_EXPRESSION_LENGTH) return null;
	}

	return {
		ast,
		canonical,
		instruments
	};
}

export function isChartExpression(selection: string): boolean {
	return parseResolvedExpression(selection) !== null;
}

export function canonicalizeChartSelection(selection: string): string | null {
	const parsedInstrument = parseInstrumentId(selection);
	if (parsedInstrument) return parsedInstrument.id;

	const parsedExpression = parseResolvedExpression(selection);
	return parsedExpression ? parsedExpression.canonical : null;
}

export function isValidChartSelection(selection: string): boolean {
	return canonicalizeChartSelection(selection) !== null;
}
