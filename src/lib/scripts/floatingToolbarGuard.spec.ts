import { Linter } from 'eslint';
import svelte from 'eslint-plugin-svelte';
import { expect, it } from 'vitest';
import {
	floatingToolbarGuard,
	sharedToolbarGuard
} from '../../../scripts/floating-toolbar-lint-guard.mjs';

function lint(code: string, filename = 'src/lib/components/ExampleFloatingToolbar.svelte') {
	return new Linter().verify(
		code,
		[...svelte.configs.base, floatingToolbarGuard(), sharedToolbarGuard()],
		filename
	);
}
function wrap(content: string) {
	return `<FloatingDrawingToolbar>${content}</FloatingDrawingToolbar>`;
}
it.each([
	'<button>Delete</button>',
	'<svg/>',
	'<DrawingLockControl/>',
	'<ToolbarAction icon="delete"/>',
	'<ToolbarAction label="Lock"/>',
	'<ToolbarAction {...action}/>',
	'<ToolbarAction label="Test" class="h-10"/>',
	'<ToolbarAction style:width={size}/>',
	'<ToolbarAction class:wide={active}/>',
	'<OpacitySlider/>',
	'<ToolbarProperty label="Fill"><input type="button"/></ToolbarProperty>'
])('rejects bespoke floating toolbar markup %s', (content) => {
	expect(lint(wrap(content)).map((entry) => entry.ruleId)).toContain('no-restricted-syntax');
});
it.each([
	'<ToolbarAction label="Test"/>',
	'<FloatingDrawingToolbar/><FloatingDrawingToolbar/>',
	'<FloatingDrawingToolbar/><style>button {color:red}</style>'
])('rejects an invalid toolbar root or local styles %s', (code) => {
	expect(lint(code).map((entry) => entry.ruleId)).toContain('no-restricted-syntax');
});
it('allows shared controls and excludes unrelated toolbars', () => {
	expect(
		lint(
			wrap(
				'<ToolbarAction label="Extend Right"/><ToolbarProperty label="Fill"><input type="color"/><OpacitySlider/></ToolbarProperty>'
			)
		)
	).toEqual([]);
	expect(lint('<button>Lock</button>', 'src/lib/components/DrawingToolbar.svelte')).toEqual([]);
});
it('requires the shared container to use the action primitive', () => {
	const file = 'src/lib/components/FloatingDrawingToolbar.svelte';
	expect(lint('<button><svg/></button>', file).map((entry) => entry.ruleId)).toContain(
		'no-restricted-syntax'
	);
	expect(lint('<ToolbarAction icon="delete"/>', file)).toEqual([]);
});
