import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import OpacitySlider from './OpacitySlider.svelte';

async function setup(value: number) {
	const onValueInput = vi.fn();
	const onValueChange = vi.fn();
	const mounted = await render(OpacitySlider, {
		props: { label: 'Fill opacity', color: '#123456', value, onValueInput, onValueChange }
	});
	const slider = page.getByRole('slider').element() as HTMLInputElement;
	return { slider, mounted, onValueInput, onValueChange };
}

it('previews quadratic opacity and commits only on change', async () => {
	const { slider, onValueInput, onValueChange } = await setup(4);
	expect(slider.valueAsNumber).toBe(20);
	for (const [position, opacity] of [
		[0, 0],
		[7, 0.5],
		[30, 9],
		[50, 25],
		[75, 56],
		[100, 100]
	]) {
		slider.valueAsNumber = position;
		slider.dispatchEvent(new Event('input', { bubbles: true }));
		expect(onValueInput).toHaveBeenLastCalledWith(opacity);
	}
	expect(onValueChange).not.toHaveBeenCalled();
	slider.dispatchEvent(new Event('change', { bubbles: true }));
	expect(onValueChange).toHaveBeenCalledExactlyOnceWith(100);
});

it('steps across 10% in both directions', async () => {
	const { slider, onValueChange, mounted } = await setup(10);
	slider.focus();
	await userEvent.keyboard('{ArrowLeft}');
	expect(onValueChange).toHaveBeenLastCalledWith(9.9);
	await userEvent.keyboard('{ArrowRight}');
	expect(onValueChange).toHaveBeenLastCalledWith(11);
	await mounted.rerender({ value: 9.9 });
	await userEvent.keyboard('{ArrowRight}');
	expect(onValueChange).toHaveBeenLastCalledWith(10);
});

it('accepts localized numbers, clamps and rounds, and cancels invalid or escaped edits', async () => {
	const { onValueChange } = await setup(12.345);
	for (const [text, key] of [
		['4,27', 'Enter'],
		['42.7', 'Enter'],
		['120', 'Enter'],
		['-5', 'Enter'],
		['bad', 'Enter'],
		['', 'Enter'],
		['5', 'Escape']
	]) {
		await page.getByRole('button').click();
		await page.getByRole('textbox').fill(text);
		await userEvent.keyboard('{' + key + '}');
	}
	expect(onValueChange.mock.calls).toEqual([[4.3], [43], [100], [0]]);
});
