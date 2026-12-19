import { app, BrowserWindow, ipcMain, net, protocol } from 'electron';
import { mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './database.ts';
import { drawings } from './drawings.ts';
import { providers, loadPreferences, savePreferences } from './settings.ts';
import { createMarket } from './market/index.ts';
import { isIpcError } from '#lib/ipc/invoke.ts';
import type { ProviderConfigurationInput } from '#lib/ipc/types.ts';
import { createArchive } from './archive.ts';
interface Options {
	data?: string;
	config?: string;
	network?: Parameters<typeof createMarket>[3];
	intercept?: (
		cmd: string,
		args: Record<string, unknown>,
		run: () => Promise<unknown>
	) => Promise<unknown>;
}
function backend(win: BrowserWindow, options: Options) {
	const config = options.config ?? join(app.getPath('appData'), 'com.aitradingeye.desktop');
	const data =
		options.data ??
		(process.platform === 'linux'
			? join(
					process.env.XDG_DATA_HOME || join(app.getPath('home'), '.local/share'),
					'com.aitradingeye.desktop'
				)
			: process.platform === 'win32'
				? join(process.env.LOCALAPPDATA || app.getPath('appData'), 'com.aitradingeye.desktop')
				: config);
	mkdirSync(data, { recursive: true });
	mkdirSync(config, { recursive: true });
	const file = join(config, 'preferences.json');
	const db = openDatabase(join(data, 'tradingeye.db'));
	const provider = providers(db, options.network?.fetch ?? fetch);
	const market = createMarket(
		db,
		provider.settings,
		(frame) => {
			if (!win.isDestroyed()) win.webContents.send('frame', frame);
		},
		options.network
	);
	const archive = createArchive(db, options.network?.fetch ?? fetch);
	const writes = new Set<Promise<unknown>>();
	async function invoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
		switch (cmd) {
			case 'get_startup_state':
			case 'retry_startup':
				return { state: 'ready' };
			case 'prepare_shutdown':
				await Promise.all(writes);
				return { state: 'ready' };
			case 'load_preferences':
				return loadPreferences(file);
			case 'save_preferences':
				savePreferences(file, args.preferences);
				return null;
			case 'get_provider_configuration':
				return provider.publicSettings();
			case 'test_provider_configuration':
				return provider.apply(args.input as ProviderConfigurationInput, true);
			case 'apply_provider_configuration': {
				const result = await provider.apply(args.input as ProviderConfigurationInput, false);
				market.reconfigure();
				return result;
			}
			case 'clear_provider_credentials': {
				const cleared = provider.clear();
				market.reconfigure();
				return cleared;
			}
			case 'cancel_history':
				archive.cancel(String(args.jobId));
				return null;
			case 'backfill_history':
				await archive.run(String(args.jobId), String(args.instrument));
				return market.invoke('load_candles', args);
			case 'subscribe_live':
			case 'unsubscribe_live':
			case 'ack_live':
			case 'list_instruments':
			case 'load_candles':
				return market.invoke(cmd, args);
			default:
				return drawings(db, cmd, args);
		}
	}
	return {
		async command(cmd: string, args: Record<string, unknown>) {
			const run = () => invoke(cmd, args);
			const task = options.intercept ? options.intercept(cmd, args, run) : run();
			if (/^(save|create|update|delete|overwrite|rename|clear|apply)_/.test(cmd)) writes.add(task);
			try {
				return await task;
			} finally {
				writes.delete(task);
			}
		},
		reset() {
			archive.reset();
			market.reset();
		},
		close() {
			archive.reset();
			market.dispose();
			db.close();
		}
	};
}
export function start(options: Options = {}) {
	protocol.registerSchemesAsPrivileged([
		{ scheme: 'chart', privileges: { standard: true, secure: true, supportFetchAPI: true } }
	]);
	void app.whenReady().then(async () => {
		const bundle = options.data ? app.getAppPath() : join(app.getAppPath(), 'dist');
		const root = resolve(bundle, '..', 'build-desktop');
		protocol.handle('chart', async (request) => {
			const url = new URL(request.url);
			const path = resolve(
				root,
				'.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
			);
			if (url.hostname !== 'app' || !path.startsWith(root + sep))
				return new Response(null, { status: 403 });
			const response = await net.fetch(pathToFileURL(path).href);
			const headers = new Headers(response.headers);
			headers.set(
				'Content-Security-Policy',
				"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'"
			);
			return new Response(response.body, { headers, status: response.status });
		});
		const win = new BrowserWindow({
			width: 1280,
			height: 800,
			minWidth: 900,
			minHeight: 600,
			autoHideMenuBar: true,
			backgroundColor: '#131722',
			icon: join(app.getAppPath(), 'desktop/icon.png'),
			webPreferences: {
				preload: join(bundle, 'preload.cjs'),
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false
			}
		});
		const url =
			!app.isPackaged && process.argv.includes('--dev') ? 'http://127.0.0.1:1420/' : 'chart://app/';
		const web = win.webContents;
		web.setWindowOpenHandler(() => ({ action: 'deny' }));
		web.on('will-navigate', (event) => event.preventDefault());
		web.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
		let service: ReturnType<typeof backend> | undefined;
		let ready = false;
		web.on('did-start-navigation', (details) => {
			if (details.isMainFrame && !details.isSameDocument) {
				ready = false;
				service?.reset();
			}
		});
		ipcMain.on('close-listener', (event, enabled: boolean) => {
			if (event.senderFrame === web.mainFrame) ready = enabled;
		});
		ipcMain.handle('command', async (event, cmd: string, args: Record<string, unknown> = {}) => {
			if (event.senderFrame !== web.mainFrame || web.getURL().split(/[?#]/)[0] !== url)
				throw new Error('Untrusted page');
			try {
				service ??= backend(win, options);
				const value = await service.command(cmd, args);

				return { value };
			} catch (error) {
				if (isIpcError(error)) return { error: { code: error.code, message: error.message } };
				return {
					error: {
						code: 'storage_failure',
						message: 'Unable to complete desktop operation. Check local storage.'
					}
				};
			}
		});
		win.on('close', (event) => {
			if (ready && !web.isCrashed()) {
				event.preventDefault();
				web.send('closing');
			}
		});
		ipcMain.on('destroy', (event) => {
			if (event.senderFrame === web.mainFrame) win.destroy();
		});
		win.on('closed', () => {
			service?.close();
			app.quit();
		});
		await win.loadURL(url);
	});
}
