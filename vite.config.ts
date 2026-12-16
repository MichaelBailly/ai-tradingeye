import { svelteDevtools } from '@sveltejs/vite-devtools-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

const isTauriDesktop = process.env.TAURI_DESKTOP === '1';
const tauriDevHost = process.env.TAURI_DEV_HOST;

export default defineConfig({
	clearScreen: false,
	server: isTauriDesktop
		? {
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
			}
		: undefined,
	plugins: [
		...(isTauriDesktop ? [] : [svelteDevtools()]),
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// Temporary Stage 1-4 integration split: desktop builds use adapter-static + src/desktop-routes
			// while existing web tests remain green until Stage 5-6 cutover.
			...(isTauriDesktop
				? {
						files: { routes: 'src/desktop-routes' },
						adapter: adapterStatic({
							pages: 'build-desktop',
							assets: 'build-desktop',
							fallback: 'index.html'
						})
					}
				: {
						adapter: adapterNode()
					})
		})
	],
	test: {
		maxWorkers: 2,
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
					include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
					exclude: ['src/lib/server/**']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					env: { DATABASE_URL: ':memory:' },
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	},
	devtools: { apply: 'serve', clientAuth: true }
});
