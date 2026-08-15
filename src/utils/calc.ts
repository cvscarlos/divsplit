import { plus, minus, times, divide } from 'number-precision';

import { round } from './transaction';

const TOKEN = /\d+(?:\.\d+)?|[+\-*/]/g;
const IS_OP = /^[+\-*/]$/;

/**
 * Evaluate a small arithmetic expression typed into the amount calculator, e.g.
 * "12,50 + 8 * 2" (a diner adding up their own items). Accepts `+ - * /` with the
 * usual precedence, a comma or dot as the decimal mark, and nothing else — no
 * parentheses, no unary minus. Returns null while the expression is incomplete
 * or malformed, so the UI can just show a dash instead of an error.
 */
export function evalExpression(input: string): number | null {
	const src = input.replace(/,/g, '.').replace(/\s+/g, '');
	const tokens = src.match(TOKEN);
	// Reject anything the tokenizer had to skip over (letters, parens, "1..2", …).
	if (!tokens || tokens.join('') !== src) return null;
	// A valid expression is number (operator number)* — always an odd token count.
	if (tokens.length % 2 === 0) return null;
	if (tokens.some((token, i) => IS_OP.test(token) !== (i % 2 === 1))) return null;

	// First pass folds * and /, leaving a flat +/- chain for the second.
	const chain: (string | number)[] = [Number(tokens[0])];
	for (let i = 1; i < tokens.length; i += 2) {
		const op = tokens[i];
		const n = Number(tokens[i + 1]);
		if (op === '*' || op === '/') {
			if (op === '/' && n === 0) return null;
			const prev = chain[chain.length - 1] as number;
			chain[chain.length - 1] = op === '*' ? times(prev, n) : divide(prev, n);
		} else {
			chain.push(op, n);
		}
	}

	let result = chain[0] as number;
	for (let i = 1; i < chain.length; i += 2) {
		const n = chain[i + 1] as number;
		result = chain[i] === '+' ? plus(result, n) : minus(result, n);
	}
	return round(result);
}
