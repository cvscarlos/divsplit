import { describe, expect, it } from 'vitest';

import { DEFAULT_EVENT_NAMES, isDefaultEventName } from './tools';
import en from '../locales/en.json';
import pt from '../locales/pt.json';

describe('isDefaultEventName', () => {
	it('covers the generated name of every language we ship', () => {
		// Guards the hard-coded list against a locale file being reworded.
		expect(DEFAULT_EVENT_NAMES).toContain(en.DEFAULT_EVENT_NAME);
		expect(DEFAULT_EVENT_NAMES).toContain(pt.DEFAULT_EVENT_NAME);
	});

	it('treats a missing name as unnamed', () => {
		expect(isDefaultEventName('')).toBe(true);
		expect(isDefaultEventName(undefined)).toBe(true);
	});

	it('is false once the user names the event', () => {
		expect(isDefaultEventName('Beach Trip')).toBe(false);
	});
});
