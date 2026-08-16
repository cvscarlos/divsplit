import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { jsonParseSafe, jsonStringifySafe } from '../utils/tools';

/** 'system' follows the OS appearance; the other two override it. */
export type Theme = 'system' | 'light' | 'dark';

/** Cycle order of the header button. */
const THEMES: Theme[] = ['system', 'light', 'dark'];

const DARK_QUERY = '(prefers-color-scheme: dark)';

interface ThemeContextValue {
	theme: Theme;
	toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const getInitialTheme = (): Theme => {
	const stored = localStorage.getItem('divsplit_theme');
	const parsed = stored ? jsonParseSafe<Theme>(stored) : 'system';
	return THEMES.includes(parsed as Theme) ? (parsed as Theme) : 'system';
};

export default function ThemeProvider({ children }: { children: ReactNode }) {
	const [theme, setTheme] = useState<Theme>(getInitialTheme());

	useEffect(() => {
		localStorage.setItem('divsplit_theme', jsonStringifySafe(theme));
		const media = window.matchMedia(DARK_QUERY);
		const apply = () =>
			document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && media.matches));
		apply();

		// On system the OS can flip at sunset — follow it live instead of waiting for a reload.
		if (theme !== 'system') return;
		media.addEventListener('change', apply);
		return () => media.removeEventListener('change', apply);
	}, [theme]);

	const toggleTheme = () => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]);

	return <ThemeContext.Provider value={{ theme, toggleTheme }}>{children}</ThemeContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useThemeContext(): ThemeContextValue {
	const context = useContext(ThemeContext);
	if (context === undefined) {
		throw new Error('useThemeContext must be used within a ThemeProvider');
	}
	return context;
}
