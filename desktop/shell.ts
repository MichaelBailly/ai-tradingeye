import { app, BrowserWindow, ipcMain, net, protocol } from 'electron';
import { mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDesktopBackend, storageError, type DesktopBackendOptions } from './backend.ts';
import type { DesktopCommands } from '#lib/ipc/types.ts';
interface Options {
	data?: string;
	config?: string;
	network?: DesktopBackendOptions['network'];
	intercept?: DesktopBackendOptions['intercept'];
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
	return createDesktopBackend({
		database: join(data, 'tradingeye.db'),
		settingsFile: join(config, 'preferences.json'),
		network: options.network,
		intercept: options.intercept,
		sendFrame(frame) {
			if (!win.isDestroyed()) win.webContents.send('frame', frame);
		}
	});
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
		// Native visibility also covers minimized windows when Chromium's visibility
		// state is held visible by debugging/profiling facilities.
		const publishVisibility = () =>
			web.send('window-visibility', win.isVisible() && !win.isMinimized());
		win.on('show', publishVisibility);
		win.on('hide', publishVisibility);
		win.on('minimize', publishVisibility);
		win.on('restore', publishVisibility);
		ipcMain.on('window-visibility-listener', (event) => {
			if (event.senderFrame === web.mainFrame) publishVisibility();
		});
		ipcMain.on('close-listener', (event, enabled: boolean) => {
			if (event.senderFrame === web.mainFrame) ready = enabled;
		});
		ipcMain.handle(
			'command',
			async <K extends keyof DesktopCommands>(
				event: Electron.IpcMainInvokeEvent,
				cmd: K,
				args: DesktopCommands[K]['args']
			) => {
				if (event.senderFrame !== web.mainFrame || web.getURL().split(/[?#]/)[0] !== url)
					throw new Error('Untrusted page');
				try {
					service ??= backend(win, options);
					const value = await service.command(cmd, args);

					return { value };
				} catch (error) {
					const normalized = storageError(error);
					return { error: { code: normalized.code, message: normalized.message } };
				}
			}
		);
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
