import { describe, expect, it } from 'vitest';

import { evalExpression } from './calc';

describe('evalExpression', () => {
	it('adds up the items of a single diner', () => {
		expect(evalExpression('12,50 + 8')).toBe(20.5);
		expect(evalExpression('12.50+8+3.25')).toBe(23.75);
	});

	it('applies multiplication before addition', () => {
		expect(evalExpression('2*3+4')).toBe(10);
		expect(evalExpression('4+2*3')).toBe(10);
		expect(evalExpression('10/4')).toBe(2.5);
	});

	it('rounds to cents instead of leaking float drift', () => {
		expect(evalExpression('0.1+0.2')).toBe(0.3);
	});

	it('returns null while the expression is unfinished or invalid', () => {
		expect(evalExpression('')).toBeNull();
		expect(evalExpression('12+')).toBeNull();
		expect(evalExpression('12++3')).toBeNull();
		expect(evalExpression('1/0')).toBeNull();
		expect(evalExpression('alert(1)')).toBeNull();
	});
});
