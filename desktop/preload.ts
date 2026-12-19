import { contextBridge, ipcRenderer } from 'electron';
import type { IpcError, LiveFrame } from '#lib/ipc/types.ts';
contextBridge.exposeInMainWorld('desktop', {
	async invoke(command: string, args?: Record<string, unknown>) {
		const result = (await ipcRenderer.invoke('command', command, args)) as {
			error?: IpcError;
			value?: unknown;
		};
		// Electron drops custom Error properties across contextBridge. Preserve the IPC code.
		// eslint-disable-next-line @typescript-eslint/only-throw-error
		if (result.error) throw result.error;
		return result.value;
	},
	onFrame(callback: (frame: LiveFrame) => void) {
		ipcRenderer.on('frame', (_, frame: LiveFrame) => callback(frame));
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
});
