import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { startFakeProviderServer } from '../e2e/desktop/fakeProviderServer.mjs';
import { setPage } from '../e2e/desktop/driver.mjs';
const headed = process.env.HEADED === '1' || process.env.HEADED === 'true';
if (process.platform === 'linux' && !headed && !process.env.TRADINGEYE_E2E_XVFB) {
	const env = { ...process.env, TRADINGEYE_E2E_XVFB: '1', XDG_SESSION_TYPE: 'x11' };
	delete env.WAYLAND_DISPLAY;
	delete env.ELECTRON_OZONE_PLATFORM_HINT;
	const result = spawnSync('xvfb-run', ['-a', process.execPath, ...process.argv.slice(1)], {
		stdio: 'inherit',
		env
	});
	if (result.error?.code !== 'ENOENT' || !process.env.DISPLAY) {
		if (result.error) console.error(result.error);
		process.exit(result.status ?? 1);
	}
}
const filter = process.argv[2] ?? '';
const files = readdirSync('e2e/desktop')
	.sort()
	.filter((f) => f.endsWith('.e2e.mjs') && f.includes(filter));
if (files.length === 0) {
	console.error(`No desktop E2E specs matched "${filter}".`);
	process.exit(1);
}
if (
	!existsSync(resolve('build-desktop-test/main.cjs')) ||
	!existsSync(resolve('build-desktop/index.html'))
) {
	console.error(
		'Desktop E2E build artifacts are missing. Run `bun run build:frontend && bun run build:test` first.'
	);
	process.exit(1);
}
const root = mkdtempSync(join(tmpdir(), 'tradingeye-'));
const fakeServer = await startFakeProviderServer();
Object.assign(process.env, {
	TRADINGEYE_E2E_DATA_DIR: join(root, 'data'),
	TRADINGEYE_E2E_CONFIG_DIR: join(root, 'config'),
	TRADINGEYE_E2E_KRAKEN_URL: fakeServer.krakenBaseUrl,
	TRADINGEYE_E2E_KRAKEN_WS_URL: fakeServer.krakenWsUrl,
	TRADINGEYE_E2E_ALPACA_URL: fakeServer.alpacaBaseUrl,
	TRADINGEYE_E2E_ALPACA_WS_URL: fakeServer.alpacaWsUrl,
	TRADINGEYE_E2E_CONTROL_URL: fakeServer.controlBaseUrl
});
try {
	for (const file of files) {
		console.log(file);
		const app = await _electron.launch({
			args: [resolve('build-desktop-test/main.cjs'), '--user-data-dir=' + join(root, 'profile')]
		});
		try {
			const page = await app.firstWindow();
			page.on('pageerror', console.error);
			page.on('console', (message) => {
				if (message.type() === 'error') console.error(message.text());
			});
			setPage(page, app);
			await import('../e2e/desktop/' + file);
			await Promise.all([
				page.waitForEvent('close', { timeout: 10000 }),
				app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
			]);
		} catch (error) {
			console.error(error);
			process.exitCode = 1;
			break;
		} finally {
			await app.evaluate(({ app }) => app.exit()).catch(() => {});
			await app.close().catch(() => {});
		}
	}
} finally {
	await fakeServer.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
