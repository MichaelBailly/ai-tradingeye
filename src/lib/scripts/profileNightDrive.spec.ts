import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const directories: string[] = [];

interface ProfileReport {
	mode: string;
	acceptance: { pass: boolean; reason: string };
	stages: Record<
		string,
		{
			status: string;
			reused?: boolean;
			errors?: string[];
			interruptedCondition?: string;
		}
	>;
	conditions: { name: string; verdicts?: Record<string, unknown> }[];
	soak?: unknown;
	reusedStages?: string[];
	invalidatedStages?: string[];
	invalidationReasons?: string[];
	reusedConditions?: string[];
}

function parseReport(raw: string): ProfileReport {
	const value: unknown = JSON.parse(raw);
	if (!value || typeof value !== 'object') throw new Error('Expected profiler report object');
	return value as ProfileReport;
}

afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function runFixture(fixture: unknown, args: string[] = [], existingDirectory?: string) {
	const directory = existingDirectory ?? mkdtempSync(join(tmpdir(), 'profile-night-drive-'));
	if (!existingDirectory) directories.push(directory);
	const fixturePath = join(directory, 'fixture.json');
	const reportPath = join(directory, 'report.json');
	writeFileSync(fixturePath, JSON.stringify(fixture));
	const result = spawnSync(
		process.execPath,
		[
			resolve('scripts/profile-night-drive.mjs'),
			'--fixture',
			fixturePath,
			'--output',
			reportPath,
			...args
		],
		{ encoding: 'utf8', timeout: 5_000 }
	);
	return {
		result,
		report: readFileSync(reportPath, 'utf8'),
		directory,
		reportPath
	};
}

it('reports an actionable preflight failure through the CLI and durable report', () => {
	const { result, report } = runFixture({
		preflight: {
			checks: [
				{ id: 'dependencies', status: 'pass' },
				{
					id: 'bundles',
					status: 'fail',
					message: 'isolated Electron bundle is stale; rebuild build-desktop-test/main.cjs'
				}
			]
		}
	});

	expect(result.status).toBe(2);
	expect(result.stderr).toContain(
		'isolated Electron bundle is stale; rebuild build-desktop-test/main.cjs'
	);
	const parsed = parseReport(report);
	expect(parsed.acceptance.pass).toBe(false);
	expect(parsed.stages.preflight.status).toBe('failed');
	expect(parsed.stages.preflight.errors).toContain(
		'isolated Electron bundle is stale; rebuild build-desktop-test/main.cjs'
	);
});

it('retains a failed CPU verdict and blocks the resource soak', () => {
	const { result, report } = runFixture({
		preflight: { checks: [{ id: 'dependencies', status: 'pass' }] },
		conditions: [
			{
				name: 'normal',
				metrics: {
					cpu: [{ pid: 100, type: 'Browser', cpuPercent: 10 }],
					frameIntervalP95Ms: 16,
					longTasksOver50Ms: 0,
					longTaskAttribution: 'decorative'
				}
			},
			{
				name: 'static',
				metrics: {
					cpu: [{ pid: 100, type: 'Browser', cpuPercent: 16 }],
					frameIntervalP95Ms: 16,
					longTasksOver50Ms: 0,
					longTaskAttribution: 'decorative'
				}
			},
			{
				name: 'animated',
				metrics: {
					cpu: [{ pid: 100, type: 'Browser', cpuPercent: 19 }],
					frameIntervalP95Ms: 16,
					longTasksOver50Ms: 0,
					longTaskAttribution: 'decorative'
				}
			}
		],
		lifecycle: { status: 'passed' },
		soak: { status: 'passed' }
	});

	expect(result.status).toBe(1);
	const parsed = parseReport(report);
	expect(parsed.stages.comparison.status).toBe('failed');
	expect(parsed.conditions[1]?.verdicts?.cpu).toEqual({
		status: 'fail',
		value: 6,
		threshold: 5,
		unit: 'percentage-points'
	});
	expect(parsed.stages.soak.status).toBe('blocked');
	expect(parsed.soak).toBeUndefined();
});

it('rejects invalid process accounting even when CPU values are present', () => {
	const fixture = {
		...passingFixture,
		conditions: passingFixture.conditions.map((condition, index) =>
			index === 1
				? {
						...condition,
						metrics: {
							...condition.metrics,
							processAccounting: {
								status: 'invalid',
								reason: 'renderer process restarted during measurement'
							}
						}
					}
				: condition
		)
	};

	const { result, report } = runFixture(fixture);

	expect(result.status).toBe(1);
	const parsed = parseReport(report);
	expect(parsed.conditions[1]?.verdicts?.processAccounting).toEqual({
		status: 'invalid',
		reason: 'renderer process restarted during measurement'
	});
	expect(parsed.stages.soak.status).toBe('blocked');
});

it('reports separate interactive and live frame-interval verdicts', () => {
	const fixture = {
		...passingFixture,
		conditions: passingFixture.conditions.map((condition, index) =>
			index === 1
				? {
						...condition,
						metrics: {
							...condition.metrics,
							interactive: { p95: 34 },
							live: { p95: 16 }
						}
					}
				: condition
		)
	};

	const { result, report } = runFixture(fixture);

	expect(result.status).toBe(1);
	const parsed = parseReport(report);
	expect(parsed.conditions[1]?.verdicts?.interactiveFrameInterval).toMatchObject({
		status: 'fail',
		value: 34,
		threshold: 33
	});
	expect(parsed.conditions[1]?.verdicts?.liveFrameInterval).toMatchObject({
		status: 'pass',
		value: 16,
		threshold: 33
	});
});

const passingFixture = {
	preflight: { checks: [{ id: 'dependencies', status: 'pass' }] },
	conditions: ['normal', 'static', 'animated'].map((name, index) => ({
		name,
		metrics: {
			cpu: [{ pid: 100, type: 'Browser', cpuPercent: index ? (index === 1 ? 15 : 20) : 10 }],
			frameIntervalP95Ms: 33,
			longTasksOver50Ms: 0,
			longTaskAttribution: 'decorative'
		}
	})),
	lifecycle: { status: 'passed', checks: ['visibility', 'toggle-cycle'] },
	soak: { status: 'passed', durationSeconds: 180 }
};

it('checkpoints completed stages and reuses a compatible resume', () => {
	const first = runFixture(passingFixture);
	expect(first.result.status).toBe(0);
	const checkpointPath = `${first.reportPath}.checkpoint.json`;
	const checkpoint = parseReport(readFileSync(checkpointPath, 'utf8'));
	expect(checkpoint.stages.comparison.status).toBe('passed');
	expect(checkpoint.stages.soak.status).toBe('passed');

	const resumed = runFixture(passingFixture, ['--resume'], first.directory);
	expect(resumed.result.status).toBe(0);
	const report = parseReport(resumed.report);
	expect(report.reusedStages).toEqual(['comparison', 'lifecycle', 'soak']);
	expect(report.stages.preflight.reused).not.toBe(true);
});

it('marks a diagnostic run as incomplete for acceptance without starting the soak', () => {
	const { result, report } = runFixture(passingFixture, ['--diagnostic']);

	expect(result.status).toBe(0);
	const parsed = parseReport(report);
	expect(parsed.mode).toBe('diagnostic');
	expect(parsed.acceptance).toEqual({
		pass: false,
		reason: 'diagnostic-incomplete'
	});
	expect(parsed.stages.soak.status).toBe('skipped-diagnostic');
	expect(parsed.soak).toBeUndefined();
});

it('does not reuse acceptance evidence for a diagnostic resume', () => {
	const first = runFixture(passingFixture);
	expect(first.result.status).toBe(0);

	const resumed = runFixture(passingFixture, ['--diagnostic', '--resume'], first.directory);
	expect(resumed.result.status).toBe(0);
	const report = parseReport(resumed.report);
	expect(report.reusedStages ?? []).toEqual([]);
	expect(report.stages.soak.status).toBe('skipped-diagnostic');
});

it('invalidates completed measurements when resume compatibility changes', () => {
	const first = runFixture(passingFixture);
	expect(first.result.status).toBe(0);
	const changed = {
		...passingFixture,
		provenance: { sourceFingerprint: 'changed-source', buildFingerprint: 'changed-build' }
	};

	const resumed = runFixture(changed, ['--resume'], first.directory);
	expect(resumed.result.status).toBe(0);
	const report = parseReport(resumed.report);
	expect(report.reusedStages ?? []).toEqual([]);
	expect(report.invalidatedStages).toEqual(['comparison', 'lifecycle', 'soak']);
	expect(report.invalidationReasons?.[0]).toContain('changed');
});

it('preserves completed conditions and marks an interrupted condition incomplete', () => {
	const { result, report } = runFixture({
		...passingFixture,
		interruptAt: 'condition:static'
	});

	expect(result.status).toBe(3);
	const parsed = parseReport(report);
	expect(parsed.stages.comparison.status).toBe('incomplete');
	expect(parsed.stages.comparison.interruptedCondition).toBe('static');
	expect(parsed.conditions.map((condition: { name: string }) => condition.name)).toEqual([
		'normal'
	]);
	expect(parsed.stages.soak.status).toBe('blocked');
});

it('resumes after the last completed condition instead of replaying it', () => {
	const interrupted = runFixture({ ...passingFixture, interruptAt: 'condition:static' });
	expect(interrupted.result.status).toBe(3);

	const resumed = runFixture(passingFixture, ['--resume'], interrupted.directory);
	expect(resumed.result.status).toBe(0);
	const report = parseReport(resumed.report);
	expect(report.reusedConditions).toEqual(['normal']);
	expect(report.conditions.map((condition) => condition.name)).toEqual([
		'normal',
		'static',
		'animated'
	]);
});

it('documents the staged CLI and exit behavior through --help', () => {
	const result = spawnSync(
		process.execPath,
		[resolve('scripts/profile-night-drive.mjs'), '--help'],
		{ encoding: 'utf8' }
	);

	expect(result.status).toBe(0);
	expect(result.stdout).toContain('--diagnostic');
	expect(result.stdout).toContain('--resume');
	expect(result.stdout).toContain('0 pass, 1 acceptance failure, 2 invalid setup');
});
