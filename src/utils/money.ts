// ponytail: module-level toggle instead of threading a flag through ~20 call sites and
// the i18n `money` formatter. Only one event is open at a time and the provider sets it
// before render. Move it into the context if two events ever render side by side.
let showCents = true;

/** Currencies without minor units (yen, …) read better with no decimals. */
export function setShowCents(value: boolean): void {
	showCents = value;
}

/**
 * Format a value as currency, with the active language's grouping/decimal separators
 * (pt-BR uses "." thousands and "," decimals). Amounts are rounded for display when
 * cents are hidden — the stored values keep their precision.
 * The "$" symbol is kept to match the rest of the UI.
 */
export function formatMoney(value: number, lng = 'en'): string {
	const locale = lng.startsWith('pt') ? 'pt-BR' : 'en-US';
	const digits = showCents ? 2 : 0;
	const n = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
		value || 0,
	);
	return `$${n}`;
}
