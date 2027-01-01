import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig({
	server: { host: '127.0.0.1', port: 1420, strictPort: true },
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
		// Limit concurrent Chromium instances.
		maxWorkers: 1,
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				server: { strictPort: false },
				test: {
					name: 'client',
					testTimeout: 30_000,
					api: {
						port: process.env.VITEST_PORT ? Number(process.env.VITEST_PORT) : 0,
						strictPort: false
					},
					browser: {
						enabled: true,
						provider: playwright(),
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	},
	devtools: process.env.VITEST ? false : { apply: 'serve', clientAuth: true }
});
