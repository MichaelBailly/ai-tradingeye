import { app, BrowserWindow } from 'electron';
import { start } from './shell.ts';

if (!app.isPackaged && process.argv.includes('--dev') && process.send) {
	// Use the same guarded close as the window button, including the pending-write drain.
	process.on('message', (message) => {
		if (message !== 'close') return;
		const win = BrowserWindow.getAllWindows()[0];
		if (win) win.close();
		else app.quit();
	});
}
start();
