import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import unicorn from 'eslint-plugin-unicorn';
import prettier from 'eslint-plugin-prettier';
import prettierConfig from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
	{ ignores: ['dist', 'node_modules'] },
	{
		files: ['**/*.{js,jsx,ts,tsx}'],
		extends: [js.configs.recommended, ...tseslint.configs.recommended, unicorn.configs.recommended],
		languageOptions: {
			ecmaVersion: 'latest',
			sourceType: 'module',
			globals: {
				...globals.browser,
				...globals.node,
			},
			parserOptions: {
				ecmaFeatures: {
					jsx: true,
				},
			},
		},
		plugins: {
			react,
			'react-hooks': reactHooks,
			'react-refresh': reactRefresh,
			'jsx-a11y': jsxA11y,
			prettier,
		},
		rules: {
			...react.configs.recommended.rules,
			...react.configs['jsx-runtime'].rules,
			...jsxA11y.configs.recommended.rules,
			...prettierConfig.rules,
			// eslint-plugin-react-hooks v7's "recommended" preset now bundles the
			// React Compiler ruleset (immutability, set-state-in-effect, purity, ...).
			// Adopting those is a separate, deliberate effort; for now keep only the
			// two long-standing rules this project already relied on.
			'react-hooks/rules-of-hooks': 'error',
			'react-hooks/exhaustive-deps': 'warn',
			'prettier/prettier': 'error',
			'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
			'react/react-in-jsx-scope': 'off',
			'react/jsx-uses-react': 'off',
			// Prop typing is handled by TypeScript, not prop-types.
			'react/prop-types': 'off',
			// Pragmatic migration: `any` is allowed in targeted spots but flagged.
			'@typescript-eslint/no-explicit-any': 'warn',
			// Components are PascalCase files, hooks/utilities kebab-case or camelCase.
			'unicorn/filename-case': ['error', { cases: { kebabCase: true, camelCase: true, pascalCase: true } }],
			// Domain abbreviations (`tx`, `params`, `props`, `db`) are the codebase's vocabulary.
			'unicorn/name-replacements': 'off',
			// React, the DOM, JSON, localforage and Mongoose all speak `null`.
			'unicorn/no-null': 'off',
			// Boolean props and state follow React/DOM naming (`active`, `checked`, `settled`).
			'unicorn/consistent-boolean-name': 'off',
			// Doc comments use conventional JSDoc: `*`-prefixed lines and one-line `/** … */`.
			'unicorn/no-asterisk-prefix-in-documentation-comments': 'off',
			'unicorn/single-line-block-comment-style': 'off',
			// Type aliases (API payloads, sort keys) stay at module scope, next to their docs.
			'unicorn/prefer-smaller-scope': ['error', { checkTypeAliases: false }],
			// Browser floor stays ES2022: Safari 15 / iOS 15 users. No rule may ask for ES2023+ built-ins.
			'unicorn/no-array-sort': 'off',
			'unicorn/no-array-reverse': 'off',
			'unicorn/no-array-splice': 'off',
			'unicorn/prefer-array-last-methods': 'off',
			'unicorn/prefer-array-find': ['error', { checkFromLast: false }],
			'unicorn/prefer-array-from-async': 'off',
			'unicorn/prefer-group-by': 'off',
			'unicorn/prefer-iterator-helpers': 'off',
			'unicorn/prefer-iterator-to-array': 'off',
			'unicorn/prefer-iterator-zip': 'off',
			'unicorn/prefer-promise-with-resolvers': 'off',
			'unicorn/prefer-set-methods': 'off',
			// Module-level singletons (db connection, sync status, money prefs) are set by their own setters.
			'unicorn/no-top-level-assignment-in-function': 'off',
			// paidBy/paidFor are persisted id-keyed JSON records; `id in record` is their membership test.
			'unicorn/no-computed-property-existence-check': 'off',
		},
		settings: {
			react: {
				// eslint-plugin-react 7.37.x's 'detect' path calls the removed
				// context.getFilename() and crashes on ESLint 10; pin the version instead.
				// Its peer range (like eslint-plugin-jsx-a11y's) stops at ESLint 9, hence the
				// `overrides` in package.json.
				version: '19.2',
			},
		},
	},
	{
		// Test builders keep explicit arguments so each case reads on its own.
		files: ['**/*.test.ts'],
		rules: {
			'unicorn/no-unnecessary-parameters': 'off',
		},
	},
	{
		// shadcn/ui primitives export their cva variants next to the component by
		// design; the fast-refresh rule doesn't apply to these generated files.
		files: ['**/components/ui/**'],
		rules: {
			'react-refresh/only-export-components': 'off',
		},
	},
);
