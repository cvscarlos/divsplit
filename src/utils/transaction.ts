import { round as npRound, plus, minus, times, divide } from 'number-precision';

import type { AmountMap } from '../types';

export interface TransactionInput {
	date: string;
	total: number;
	description: string;
}

// All money math rounds to 2 decimals via number-precision, which avoids binary-float
// drift (e.g. 0.1 + 0.2 or Math.round(1.005 * 100) landing a cent off).
export function round(value: number): number {
	return npRound(value, 2);
}

export const sumAmounts = (m: AmountMap = {}): number => {
	const values = Object.values(m);
	return values.length > 0 ? plus(...values) : 0;
};

/**
 * A transaction is balanced when both sides add up to the total: the payers (`paidBy`)
 * cover it and the consumers (`paidFor`) account for all of it. Cent-rounding tolerated.
 */
export function isTransactionBalanced(total: number, paidBy: AmountMap, paidFor: AmountMap): boolean {
	return round(minus(total, sumAmounts(paidBy))) === 0 && round(minus(total, sumAmounts(paidFor))) === 0;
}

/**
 * Split `cents` across `n` slots as evenly as possible; the sum of the result always equals
 * `cents`. An even amount lands the same on each slot; an indivisible one drops the leftover
 * cents on the first slots (sign-aware, so negatives spread the same way).
 */
export function splitCents(cents: number, n: number): number[] {
	if (n <= 0) return [];
	const step = Math.sign(cents);
	const base = Math.trunc(cents / n);
	let extra = cents - base * n;
	return Array.from({ length: n }, () => {
		const add = base + (extra === 0 ? 0 : step);
		if (extra !== 0) extra -= step;
		return add;
	});
}

/**
 * Distribute `total` across the members present in `amounts`: members the user
 * typed an amount for (flagged in `manual`) keep their value; everyone else
 * splits the leftover equally, with any rounding remainder landing on the last
 * auto member so the column always sums back to `total`.
 */
export function autoSplit(amounts: AmountMap, manual: Record<string, boolean>, total: number): AmountMap {
	const ids = Object.keys(amounts);
	const autoIds = ids.filter((id) => !manual[id]);
	const next: AmountMap = { ...amounts };
	if (autoIds.length === 0) return next;

	const manualIds = ids.filter((id) => manual[id]);
	const manualSum = manualIds.length > 0 ? plus(...manualIds.map((id) => amounts[id] || 0)) : 0;
	// Only the non-negative leftover is split; if manual amounts already exceed the
	// total the auto members get 0 (over-allocation surfaces as a negative "remaining").
	const leftover = Math.max(0, minus(total, manualSum));
	const each = round(divide(leftover, autoIds.length));
	for (const id of autoIds) next[id] = each;

	// Land the rounding remainder of the split on the last auto member (within the pool only).
	const diff = round(minus(leftover, times(each, autoIds.length)));
	const last = autoIds.at(-1);
	if (last !== undefined && diff !== 0 && leftover > 0) next[last] = round(plus(next[last], diff));
	return next;
}

/**
 * Validate the required transaction fields. Returns an i18n key for the error (localized at
 * the call site), or null when the input is valid.
 */
export function getTransactionError({ date, total, description }: TransactionInput): string | null {
	if (!date || !total || !description) {
		return 'FILL_REQUIRED_FIELDS';
	}
	if (Number.isNaN(new Date(date).getTime())) {
		return 'INVALID_DATE';
	}
	return null;
}
