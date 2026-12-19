import type { DesktopInvoke, LiveChannelLike, LiveFrame } from './types.ts';
declare global {
	interface Window {
		desktop: {
			invoke: DesktopInvoke;
			onFrame(handler: (frame: LiveFrame) => void): void;
			onClose(handler: () => void): () => void;
			destroy(): void;
		};
	}
}
let active: LiveChannelLike | undefined;
let listening = false;
export const invoke: DesktopInvoke = (cmd, args) => {
	if (cmd === 'subscribe_live' && args) {
		const { onEvent, ...payload } = args;
		active = onEvent as LiveChannelLike;
		if (!listening) {
			window.desktop.onFrame((frame) => active?.onmessage?.(frame));
			listening = true;
		}
		args = payload;
	}
	return window.desktop.invoke(cmd, args);
};
