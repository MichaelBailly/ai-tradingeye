import {
	floatingToolbarGuard,
	sharedToolbarGuard
} from './scripts/floating-toolbar-lint-guard.mjs';
import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';
import { createDrawingFixtureLintGuardConfig } from './scripts/drawing-fixture-lint-guard.mjs';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	{ ignores: ['.agents/skills/**', '.gemini/skills/**'] },
	js.configs.recommended,
	ts.configs.recommendedTypeChecked,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		languageOptions: {
			parserOptions: { projectService: true },
			globals: { ...globals.browser, ...globals.node }
		},
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser
			}
		}
	},
	{
		files: ['scripts/**/*.mjs', 'e2e/**/*.mjs'],
		extends: [ts.configs.disableTypeChecked]
	},
	{
		files: ['e2e/desktop/**/*.e2e.mjs'],
		languageOptions: {
			globals: {
				...globals.mocha,
				$: 'readonly',
				$$: 'readonly',
				browser: 'readonly'
			}
		}
	},
	{
		files: ['**/*.spec.ts'],
		rules: {
			// Vitest asymmetric matchers such as expect.closeTo() return any.
			'@typescript-eslint/no-unsafe-assignment': 'off',
			'@typescript-eslint/no-unsafe-return': 'off'
		}
	},
	createDrawingFixtureLintGuardConfig(),
	floatingToolbarGuard(),
	sharedToolbarGuard()
);
