export interface WindowCloseBridge {
	listenCloseRequested(handler: () => void): Promise<() => void>;
	destroyWindow(): Promise<void>;
}
export function createDesktopWindowCloseBridge(): WindowCloseBridge {
	return {
		listenCloseRequested(handler) {
			return Promise.resolve(window.desktop?.onClose(handler) ?? (() => {}));
		},
		destroyWindow() {
			window.desktop?.destroy();
			return Promise.resolve();
		}
	};
}
