import { describe, expect, it } from 'vitest';
import { formatPrice } from './priceScale';

describe('formatPrice', () => {
	it('applies the sub-$1 4-decimal rule only for US Stocks, preserving configured priceDecimals for crypto', () => {
		expect(formatPrice(0.5, 2, 'crypto')).toBe('0.50');
		expect(formatPrice(0.5, 2)).toBe('0.50');
		expect(formatPrice(0.5, 2, 'us_equity')).toBe('0.5000');
		expect(formatPrice(198.4, 2, 'us_equity')).toBe('198.40');
		expect(formatPrice(0.5, 5, 'crypto')).toBe('0.50000');
	});
});
