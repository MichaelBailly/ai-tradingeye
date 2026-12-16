import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export interface WindowCloseBridge {
	listenCloseRequested(handler: () => void): Promise<() => void>;
	destroyWindow(): Promise<void>;
}

export function createTauriWindowCloseBridge(): WindowCloseBridge {
	return {
		async listenCloseRequested(handler: () => void): Promise<() => void> {
			if (!isTauri()) {
				return () => {};
			}
			const currentWindow = getCurrentWindow();
			return currentWindow.onCloseRequested((event) => {
				event.preventDefault();
				handler();
			});
		},

		async destroyWindow(): Promise<void> {
			if (!isTauri()) {
				return;
			}
			const currentWindow = getCurrentWindow();
			await currentWindow.destroy();
		}
	};
}
