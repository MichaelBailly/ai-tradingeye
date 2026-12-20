import { Linter } from 'eslint';
import ts from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import {
	createDrawingFixtureLintGuardConfig,
	DRAWING_FIXTURE_GUARD_FILES
} from '../../../scripts/drawing-fixture-lint-guard.mjs';

function lintFixtureSnippet(code: string, filename = 'e2e/ui/mockDesktopIpc.ts') {
	const linter = new Linter({ configType: 'flat' });
	return linter.verify(
		code,
		[
			{
				files: ['**/*.ts'],
				languageOptions: { parser: ts.parser }
			},
			createDrawingFixtureLintGuardConfig()
		],
		filename
	);
}

describe('Drawing fixture ESLint guard', () => {
	it('scopes the guard to Drawing IPC mock and fixture files', () => {
		expect(DRAWING_FIXTURE_GUARD_FILES).toEqual(
			expect.arrayContaining([
				'e2e/ui/mockDesktopIpc.ts',
				'src/lib/ipc/drawingFixtures.ts',
				'src/lib/ipc/drawings.spec.ts',
				'src/lib/components/DesktopChartParity.svelte.spec.ts',
				'src/lib/components/DesktopChartPage.svelte.spec.ts'
			])
		);
	});

	it.each([
		['direct as Drawing', 'const d = { id: "1" } as Drawing;'],
		['direct as RectangleDrawing', 'const d = { id: "1" } as RectangleDrawing;'],
		['direct as RayDrawing', 'const d = { id: "1" } as RayDrawing;'],
		[
			'direct as FibonacciRetracementDrawing',
			'const d = { id: "1" } as FibonacciRetracementDrawing;'
		],
		[
			'direct as DrawingsResponse',
			'const r = { instrument: "KRAKEN:BTC/USD" } as DrawingsResponse;'
		],
		['double assertion via unknown', 'const d = { id: "1" } as unknown as Drawing;'],
		['double assertion via any', 'const d = { id: "1" } as any as Drawing;'],
		['double assertion to variant', 'const d = { id: "1" } as unknown as RectangleDrawing;'],
		['angle-bracket assertion', 'const d = <Drawing>{ id: "1" };'],
		['angle-bracket double assertion', 'const d = <Drawing>(<unknown>{ id: "1" });'],
		['array assertion', 'const list = [{ id: "1" }] as Drawing[];'],
		['generic Array assertion', 'const list = [{ id: "1" }] as Array<Drawing>;'],
		['Promise wrapper assertion', 'const p = Promise.resolve({ id: "1" }) as Promise<Drawing>;'],
		['union assertion', 'const d = { id: "1" } as Drawing | null;'],
		[
			'object wrapper assertion',
			'const r = { instrument: "KRAKEN:BTC/USD", drawings: [{}] } as { instrument: string; drawings: Drawing[] };'
		],
		[
			'indexed access into DrawingsResponse drawings',
			'const list = [{ id: "1" }] as DrawingsResponse["drawings"];'
		]
	])('rejects prohibited fixture assertion: %s', (_label, code) => {
		const messages = lintFixtureSnippet(code);
		expect(messages).toHaveLength(1);
		expect(messages[0]?.ruleId).toBe('no-restricted-syntax');
	});

	it.each([
		['explicit Drawing type annotation', 'const d: Drawing = makeDrawing();'],
		['explicit RectangleDrawing annotation', 'const d: RectangleDrawing = makeRect();'],
		['satisfies Drawing', 'const d = makeDrawing() satisfies Drawing;'],
		['narrowing CreateDrawingInput arg', 'const input = args.input as CreateDrawingInput;'],
		['narrowing UpdateDrawingInput arg', 'const patch = args.input as UpdateDrawingInput;'],
		['indexed access type narrowing', 'const pts = raw as Drawing["points"];'],
		['explicit unknown malformed payload', 'const malformed = { bad: true } as unknown;'],
		['as const assertion', 'const kinds = ["rectangle", "ray"] as const;'],
		['invoke as never in test harness', 'createIpcDrawingPersistence(invoke as never);'],
		['non-Drawing assertion', 'const tf = raw as Timeframe;']
	])('accepts valid pattern: %s', (_label, code) => {
		const messages = lintFixtureSnippet(code);
		expect(messages).toEqual([]);
	});

	it('does not apply outside the scoped fixture/mock files', () => {
		const messages = lintFixtureSnippet(
			'const d = { id: "1" } as Drawing;',
			'src/lib/ipc/drawings.ts'
		);
		expect(messages).toEqual([]);
	});
});
