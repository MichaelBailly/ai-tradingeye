const FOCUSABLE_SELECTOR = [
	'button:not(:disabled)',
	'input:not(:disabled):not([type="hidden"])',
	'select:not(:disabled)',
	'textarea:not(:disabled)',
	'a[href]',
	'[tabindex]:not([tabindex="-1"])'
].join(', ');

function isVisibleFocusable(el: HTMLElement): boolean {
	if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
	if (el.getClientRects().length === 0) return false;
	const style = window.getComputedStyle(el);
	return style.visibility !== 'hidden' && style.display !== 'none';
}

function getFocusableControls(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		(el) => el !== container && isVisibleFocusable(el)
	);
}

/** Trap keyboard focus dynamically in a settings dialog and restore its opener on dismissal. */
export function trapDialogFocus(element: HTMLElement, onClose: () => void): () => void {
	const previousFocus = document.activeElement;
	const initialControls = getFocusableControls(element);
	const initialTarget =
		initialControls.find((control) => control.tagName === 'INPUT') ?? initialControls[0] ?? element;
	initialTarget.focus({ preventScroll: true });

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			if (event.target instanceof HTMLElement && event.target.hasAttribute('data-escape-cancel'))
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			onClose();
			return;
		}
		if (event.key !== 'Tab') return;

		const controls = getFocusableControls(element);
		event.preventDefault();
		if (controls.length === 0) {
			element.focus();
			return;
		}
		const active = document.activeElement as HTMLElement | null;
		const index = active ? controls.indexOf(active) : -1;
		if (index === -1) {
			(event.shiftKey ? controls[controls.length - 1] : controls[0])?.focus();
			return;
		}
		const nextIndex = (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
		controls[nextIndex]?.focus();
	}

	window.addEventListener('keydown', handleKeydown, { capture: true });
	return () => {
		window.removeEventListener('keydown', handleKeydown, { capture: true });
		if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
			previousFocus.focus();
		}
	};
}
