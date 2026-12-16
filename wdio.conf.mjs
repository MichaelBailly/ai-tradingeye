import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { startFakeProviderServer } from './e2e/desktop/fakeProviderServer.mjs';

const binaryName = process.platform === 'win32' ? 'ai-tradingeye.exe' : 'ai-tradingeye';
const defaultBinaryPath = path.resolve(
	import.meta.dirname,
	'src-tauri',
	'target',
	'debug',
	binaryName
);

const applicationPath = process.env.TRADINGEYE_E2E_APP_BINARY || defaultBinaryPath;

let tempRoot = null;
let fakeServer = null;

export const config = {
	runner: 'local',
	specs: ['./e2e/desktop/**/*.e2e.mjs'],
	maxInstances: 1,
	logLevel: 'warn',
	framework: 'mocha',
	reporters: ['spec'],
	mochaOpts: {
		ui: 'bdd',
		timeout: 60_000
	},
	services: [
		[
			'@wdio/tauri-service',
			{
				driverProvider: 'embedded'
			}
		]
	],
	capabilities: [
		{
			browserName: 'tauri',
			'tauri:options': {
				application: applicationPath
			}
		}
	],
	async onPrepare() {
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tradingeye-e2e-'));
		const dataDir = path.join(tempRoot, 'data');
		const configDir = path.join(tempRoot, 'config');
		fs.mkdirSync(dataDir, { recursive: true });
		fs.mkdirSync(configDir, { recursive: true });

		fakeServer = await startFakeProviderServer();

		process.env.TRADINGEYE_E2E_DATA_DIR = dataDir;
		process.env.TRADINGEYE_E2E_CONFIG_DIR = configDir;
		process.env.TRADINGEYE_E2E_KRAKEN_URL = fakeServer.krakenBaseUrl;
		process.env.TRADINGEYE_E2E_KRAKEN_WS_URL = fakeServer.krakenWsUrl;
		process.env.TRADINGEYE_E2E_ALPACA_URL = fakeServer.alpacaBaseUrl;
		process.env.TRADINGEYE_E2E_ALPACA_WS_URL = fakeServer.alpacaWsUrl;
		process.env.TRADINGEYE_E2E_CONTROL_URL = fakeServer.controlBaseUrl;
	},
	async onComplete() {
		if (fakeServer) {
			await fakeServer.close();
			fakeServer = null;
		}
		if (tempRoot) {
			const rootToRemove = tempRoot;
			tempRoot = null;
			try {
				fs.rmSync(rootToRemove, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
			} catch (error) {
				// Windows may briefly hold WebView2/SQLite handles in the temp directory
				// after the final worker exits; best-effort cleanup should not fail the suite.
				console.warn(`[e2e:desktop] Warning: failed to remove temp dir ${rootToRemove}:`, error);
			}
		}
	}
};
