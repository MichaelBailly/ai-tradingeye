/** Trap keyboard focus in a settings dialog and restore its opener on dismissal. */
export function trapDialogFocus(element: HTMLElement, onClose: () => void): () => void {
	const previousFocus = document.activeElement;
	const controls = Array.from(element.querySelectorAll<HTMLElement>('button, input'));
	element.querySelector('input')?.focus();
	function handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopImmediatePropagation();
			onClose();
		} else if (event.key === 'Tab') {
			event.preventDefault();
			const index = controls.indexOf(document.activeElement as HTMLElement);
			controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
		}
	}
	window.addEventListener('keydown', handleKeydown, { capture: true });
	return () => {
		window.removeEventListener('keydown', handleKeydown, { capture: true });
		if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
	};
}
