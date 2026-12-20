import { contextBridge, ipcRenderer } from 'electron';
import type { IpcError, LiveFrame, DesktopCommands, DesktopBridge } from '#lib/ipc/types.ts';
contextBridge.exposeInMainWorld('desktop', {
	async invoke<K extends keyof DesktopCommands>(command: K, args: DesktopCommands[K]['args']) {
		const result = (await ipcRenderer.invoke('command', command, args)) as {
			error?: IpcError;
			value: DesktopCommands[K]['result'];
		};
		// Electron drops custom Error properties across contextBridge. Preserve the IPC code.
		// eslint-disable-next-line @typescript-eslint/only-throw-error
		if (result.error) throw result.error;
		return result.value;
	},
	onFrame(callback: (frame: LiveFrame) => void) {
		const listener = (_: Electron.IpcRendererEvent, frame: LiveFrame) => callback(frame);
		ipcRenderer.on('frame', listener);
		return () => {
			ipcRenderer.off('frame', listener);
		};
	},
	onWindowVisibility(callback: (visible: boolean) => void) {
		const listener = (_: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
		ipcRenderer.on('window-visibility', listener);
		ipcRenderer.send('window-visibility-listener');
		return () => ipcRenderer.off('window-visibility', listener);
	},
	onClose(callback: () => void) {
		const listener = () => callback();
		ipcRenderer.on('closing', listener);
		ipcRenderer.send('close-listener', true);
		return () => {
			ipcRenderer.off('closing', listener);
			ipcRenderer.send('close-listener', ipcRenderer.listenerCount('closing') > 0);
		};
	},
	destroy() {
		ipcRenderer.send('destroy');
	}
} satisfies DesktopBridge);
