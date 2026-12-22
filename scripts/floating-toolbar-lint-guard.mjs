/** @returns {import('eslint').Linter.Config} */
export function floatingToolbarGuard() {
	return {
		files: ['src/**/*FloatingToolbar.svelte'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector:
						'Program:not(:has(> SvelteElement[name.name="FloatingDrawingToolbar"])), Program > SvelteElement:not([name.name="FloatingDrawingToolbar"]), SvelteElement[name.name="FloatingDrawingToolbar"] ~ SvelteElement[name.name="FloatingDrawingToolbar"]',
					message: 'Render FloatingDrawingToolbar as the root of each Drawing toolbar.'
				},
				{
					selector:
						'SvelteElement:not([name.name=/^(FloatingDrawingToolbar|ToolbarAction|ToolbarProperty|input|OpacitySlider)$/])',
					message:
						'Use ToolbarAction for text actions or ToolbarProperty for editors. The shared toolbar owns all icon buttons.'
				},
				{
					selector:
						'SvelteElement[name.name="ToolbarAction"] SvelteAttribute[key.name="icon"], SvelteElement[name.name="ToolbarAction"] SvelteSpreadAttribute',
					message:
						'Only FloatingDrawingToolbar can supply icon actions. Pass a text label explicitly.'
				},
				{
					selector:
						'SvelteStyleElement, SvelteAttribute[key.name=/^(class|style)$/], SvelteDirective[kind="Class"], SvelteStyleDirective',
					message: 'Keep sizing and styles in the shared toolbar primitives.'
				},
				{
					selector:
						'SvelteElement[name.name=/^(input|OpacitySlider)$/]:not(SvelteElement[name.name="ToolbarProperty"] *)',
					message: 'Group property editors in a labeled ToolbarProperty.'
				},
				{
					selector:
						'SvelteElement[name.name="ToolbarAction"] SvelteAttribute[key.name="label"] SvelteLiteral[value=/^(Settings|Lock|Unlock|Delete)$/i]',
					message: 'The shared toolbar supplies Settings, Lock and Delete.'
				},
				{
					selector:
						'SvelteElement[name.name="input"]:not(:has(SvelteAttribute[key.name="type"] SvelteLiteral[value="color"]))',
					message: 'Use an approved property editor. Only color inputs are supported directly.'
				}
			]
		}
	};
}

/** @returns {import('eslint').Linter.Config} */
export function sharedToolbarGuard() {
	return {
		files: ['src/**/FloatingDrawingToolbar.svelte'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector:
						'SvelteElement[name.name=/^(button|svg)$/], SvelteElement[name.name="ToolbarAction"] SvelteAttribute[key.name=/^(class|style)$/], SvelteStyleElement',
					message: 'Use ToolbarAction for common actions and keep action styling in that primitive.'
				}
			]
		}
	};
}
