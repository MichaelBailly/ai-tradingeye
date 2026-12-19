import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4173);

export default defineConfig({
	testDir: './e2e/ui',
	workers: 1,
	use: { baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium' },
	webServer: {
		command: `bun run build:frontend && node scripts/serve-desktop-spa.mjs --port ${port}`,
		url: `http://127.0.0.1:${port}`,
		timeout: 120_000
	},
	testMatch: '**/*.e2e.{ts,js}'
});
