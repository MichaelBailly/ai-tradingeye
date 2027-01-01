import type { Instrument } from '#lib/types/market.ts';

export const MAX_EXPRESSION_LENGTH = 512;
export const MAX_EXPRESSION_PAREN_DEPTH = 16;
export const MAX_EXPRESSION_INSTRUMENTS = 10;

export type BinaryOperator = '+' | '-' | '*' | '/';

export type ParsedExpressionNode =
	| {
			type: 'number';
			value: number;
			raw: string;
			start: number;
			end: number;
	  }
	| {
			type: 'instrument';
			raw: string;
			start: number;
			end: number;
	  }
	| {
			type: 'unary';
			operator: '-';
			operand: ParsedExpressionNode;
			start: number;
			end: number;
	  }
	| {
			type: 'binary';
			operator: BinaryOperator;
			left: ParsedExpressionNode;
			right: ParsedExpressionNode;
			start: number;
			end: number;
	  };

export type ResolvedExpressionNode =
	| {
			type: 'number';
			value: number;
	  }
	| {
			type: 'instrument';
			id: string;
	  }
	| {
			type: 'unary';
			operator: '-';
			operand: ResolvedExpressionNode;
	  }
	| {
			type: 'binary';
			operator: BinaryOperator;
			left: ResolvedExpressionNode;
			right: ResolvedExpressionNode;
	  };

export type ExpressionErrorCode =
	| 'syntax'
	| 'constant_only'
	| 'division_by_zero'
	| 'unknown_instrument'
	| 'ambiguous_instrument'
	| 'limit_exceeded';

export interface ExpressionError {
	code: ExpressionErrorCode;
	message: string;
	start?: number;
	end?: number;
	token?: string;
	candidates?: Instrument[];
}

export type ExpressionResult<T> =
	| { ok: true; value: T }
	| { ok: false; error: ExpressionError };

export interface ResolvedExpression {
	ast: ResolvedExpressionNode;
	canonical: string;
	instruments: string[];
}
