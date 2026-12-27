export const DRAWING_FIXTURE_GUARD_FILES = [
	'e2e/ui/mockDesktopIpc.ts',
	'src/lib/ipc/drawingFixtures.ts',
	'src/lib/ipc/drawingFixtures.spec.ts',
	'src/lib/ipc/drawings.spec.ts',
	'src/lib/components/DesktopChartParity.svelte.spec.ts',
	'src/lib/components/DesktopChartPage.svelte.spec.ts'
];

const DRAWING_RESPONSE_TYPE_PATTERN =
	'/^(Drawing|RectangleDrawing|RayDrawing|HorizontalLineDrawing|FibonacciRetracementDrawing|DrawingsResponse)$/';

const DRAWING_FIXTURE_GUARD_MESSAGE =
	'Do not assert Drawing IPC fixtures into Drawing response model types; use typed builders, explicit annotations, or `satisfies` checks instead.';

export const DRAWING_FIXTURE_GUARD_SELECTORS = [
	{
		selector: `:matches(TSAsExpression, TSTypeAssertion) > TSTypeReference.typeAnnotation[typeName.name=${DRAWING_RESPONSE_TYPE_PATTERN}]`,
		message: DRAWING_FIXTURE_GUARD_MESSAGE
	},
	{
		selector: `:matches(TSAsExpression, TSTypeAssertion) > :not(TSIndexedAccessType).typeAnnotation > TSTypeReference[typeName.name=${DRAWING_RESPONSE_TYPE_PATTERN}]`,
		message: DRAWING_FIXTURE_GUARD_MESSAGE
	},
	{
		selector: `:matches(TSAsExpression, TSTypeAssertion) > .typeAnnotation :not(TSIndexedAccessType) > TSTypeReference[typeName.name=${DRAWING_RESPONSE_TYPE_PATTERN}]`,
		message: DRAWING_FIXTURE_GUARD_MESSAGE
	},
	{
		selector:
			':matches(TSAsExpression, TSTypeAssertion) TSIndexedAccessType[objectType.typeName.name="DrawingsResponse"]',
		message: DRAWING_FIXTURE_GUARD_MESSAGE
	}
];

/** @returns {import('eslint').Linter.Config} */
export function createDrawingFixtureLintGuardConfig() {
	return {
		files: DRAWING_FIXTURE_GUARD_FILES,
		rules: {
			'no-restricted-syntax': ['error', ...DRAWING_FIXTURE_GUARD_SELECTORS]
		}
	};
}
