import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4173);

export default defineConfig({
	use: { baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium' },
	webServer: {
		command: `npm run build:web && npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
		url: `http://127.0.0.1:${port}`,
		env: { DATABASE_URL: ':memory:' },
		timeout: 120_000
	},
	testMatch: '**/*.e2e.{ts,js}'
});
