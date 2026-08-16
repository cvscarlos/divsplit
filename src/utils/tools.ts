/**
 * The auto-generated name a new event starts with, in every language we ship — keep in
 * sync with `DEFAULT_EVENT_NAME` in `locales/*.json`. Hard-coded rather than resolved
 * through i18n so an event named in one language is still recognised as unnamed in
 * another, and so switching the UI language can't change the answer mid-session.
 */
export const DEFAULT_EVENT_NAMES = ['My event', 'Meu evento'];

/** True while the user hasn't given the event a name of their own. */
export function isDefaultEventName(name = ''): boolean {
	const trimmed = name.trim();
	return !trimmed || DEFAULT_EVENT_NAMES.includes(trimmed);
}

export function jsonStringifySafe(obj: unknown): string {
	try {
		return JSON.stringify(obj);
	} catch (error) {
		console.error('Error stringifying object:', error);
		return '';
	}
}

export function jsonParseSafe<T = unknown>(jsonString: string): T | Record<string, never> {
	try {
		return JSON.parse(jsonString) as T;
	} catch (error) {
		console.error('Error parsing JSON string:', error);
		return {};
	}
}
