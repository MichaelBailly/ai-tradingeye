export function isEditableTarget(target: EventTarget | null): boolean {
	if (!target || !(target instanceof Element)) return false;
	const tagName = target.tagName;
	if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
		return true;
	}
	if (target instanceof HTMLElement && target.isContentEditable) {
		return true;
	}
	return (
		target.closest('[contenteditable="true"], [data-suppress-chart-shortcuts="true"]') !== null
	);
}
