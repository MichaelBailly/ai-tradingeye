import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

const tauriDevHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
	clearScreen: false,
	server: {
		port: 1420,
		strictPort: true,
		host: tauriDevHost || false,
		hmr: tauriDevHost
			? {
					protocol: 'ws',
					host: tauriDevHost,
					port: 1421
				}
			: undefined,
		watch: {
			ignored: ['**/src-tauri/**']
		}
	},
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapterStatic({
				pages: 'build-desktop',
				assets: 'build-desktop',
				fallback: 'index.html'
			})
		})
	],
	test: {
		// Shared budget for Node and browser tests; override with --maxWorkers.
		maxWorkers: 1,
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'client',
					testTimeout: 30_000,
					browser: {
						enabled: true,
						provider: playwright(),
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'unit',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	},
	devtools: { apply: 'serve', clientAuth: true }
});
