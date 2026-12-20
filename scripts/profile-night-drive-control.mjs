import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const REPORT_VERSION = 1;
const CPU_LIMITS = { static: 5, animated: 10 };
const FRAME_INTERVAL_LIMIT_MS = 33;

export const EXIT_CODES = Object.freeze({
	pass: 0,
	acceptanceFailed: 1,
	invalidSetup: 2,
	incomplete: 3
});

export function parseProfileArgs(argv) {
	const options = {
		output: 'night-drive-profile.json',
		diagnostic: false,
		resume: false,
		help: false
	};
	for (let index = 0; index < argv.length; index++) {
		const argument = argv[index];
		if (argument === '--help') {
			options.help = true;
			continue;
		}
		if (argument === '--diagnostic') {
			options.diagnostic = true;
			continue;
		}
		if (argument === '--resume') {
			options.resume = true;
			continue;
		}
		if (argument === '--fixture' || argument === '--output') {
			const value = argv[++index];
			if (!value) throw new Error(`Missing value for ${argument}`);
			options[argument.slice(2)] = resolve(value);
			continue;
		}
		if (argument.startsWith('-')) throw new Error(`Unknown option: ${argument}`);
		options.output = resolve(argument);
	}
	return options;
}

export function profileUsage() {
	return `Usage: bun run profile:night-drive [--diagnostic] [--resume] [--output <path>]

Stages: preflight -> comparison -> lifecycle -> resource soak -> final report.
--diagnostic  Run preflight and abbreviated comparisons; never produces acceptance evidence.
--resume      Revalidate preflight, then reuse compatible completed stages and condition boundaries.
--output      JSON report path (default: night-drive-profile.json).

Exit codes: 0 pass, 1 acceptance failure, 2 invalid setup/incompatible checkpoint, 3 incomplete.
`;
}

function initialReport(options, fixture) {
	return {
		schemaVersion: REPORT_VERSION,
		mode: options.diagnostic ? 'diagnostic' : 'acceptance',
		acceptance: {
			pass: false,
			reason: 'incomplete'
		},
		environment: fixture.environment ?? {},
		provenance: fixture.provenance ?? { source: 'fixture' },
		configuration: fixture.configuration ?? {},
		stages: {
			preflight: { status: 'pending' },
			comparison: { status: 'pending' },
			lifecycle: { status: 'pending' },
			soak: { status: 'pending' },
			report: { status: 'pending' }
		},
		artifacts: [],
		conditions: []
	};
}

function compatibilityFor(fixture, options) {
	const stableFixture = { ...fixture };
	delete stableFixture.interruptAt;
	return {
		mode: options.diagnostic ? 'diagnostic' : 'acceptance',
		fixture: createHash('sha256').update(JSON.stringify(stableFixture)).digest('hex'),
		configuration: fixture.configuration ?? {},
		runtime: fixture.environment ?? {},
		source: fixture.provenance?.sourceFingerprint ?? 'fixture',
		build: fixture.provenance?.buildFingerprint ?? 'fixture'
	};
}

export function writeProfileReport(path, report) {
	const output = resolve(path);
	const temporary = `${output}.${process.pid}.tmp`;
	mkdirSync(dirname(output), { recursive: true });
	writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
	renameSync(temporary, output);
}

function processTotal(processes) {
	if (!Array.isArray(processes) || processes.length === 0)
		return { status: 'invalid', reason: 'missing process CPU measurements' };
	if (
		processes.some(
			(process) =>
				!Number.isFinite(process.cpuPercent) ||
				process.cpuPercent < 0 ||
				!Number.isInteger(process.pid) ||
				!process.type
		)
	)
		return { status: 'invalid', reason: 'invalid process CPU accounting' };
	return {
		status: 'valid',
		value: processes.reduce((sum, process) => sum + process.cpuPercent, 0)
	};
}

export function evaluateProfileConditions(conditions) {
	const names = ['normal', 'static', 'animated'];
	if (
		!Array.isArray(conditions) ||
		conditions.length !== names.length ||
		conditions.some((condition, index) => condition.name !== names[index])
	)
		return {
			status: 'incomplete',
			error: 'Expected complete normal, static and animated condition measurements'
		};

	const totals = conditions.map((condition) => processTotal(condition.metrics?.cpu));
	const baseline = totals[0].value;
	const evaluated = conditions.map((condition, index) => {
		const total = totals[index];
		const accounting = condition.metrics?.processAccounting;
		const verdicts = {};
		if (accounting?.status === 'invalid') {
			verdicts.processAccounting = {
				status: 'invalid',
				reason: accounting.reason ?? 'invalid process CPU accounting'
			};
		} else if (total.status === 'invalid') {
			verdicts.processAccounting = { status: 'invalid', reason: total.reason };
		} else {
			verdicts.processAccounting = { status: 'pass' };
			if (index > 0) {
				const value = total.value - baseline;
				const threshold = CPU_LIMITS[condition.name];
				verdicts.cpu = {
					status: value <= threshold ? 'pass' : 'fail',
					value,
					threshold,
					unit: 'percentage-points'
				};
			}
		}

		const interactiveP95 = condition.metrics?.interactive?.p95;
		const liveP95 = condition.metrics?.live?.p95;
		const p95 =
			condition.metrics?.frameIntervalP95Ms ??
			Math.max(
				Number.isFinite(interactiveP95) ? interactiveP95 : Number.NEGATIVE_INFINITY,
				Number.isFinite(liveP95) ? liveP95 : Number.NEGATIVE_INFINITY
			);
		verdicts.frameInterval = {
			status: Number.isFinite(p95) ? (p95 <= FRAME_INTERVAL_LIMIT_MS ? 'pass' : 'fail') : 'invalid',
			value: p95,
			threshold: FRAME_INTERVAL_LIMIT_MS,
			unit: 'milliseconds'
		};
		if (interactiveP95 !== undefined) {
			verdicts.interactiveFrameInterval = {
				status: interactiveP95 <= FRAME_INTERVAL_LIMIT_MS ? 'pass' : 'fail',
				value: interactiveP95,
				threshold: FRAME_INTERVAL_LIMIT_MS,
				unit: 'milliseconds'
			};
		}
		if (liveP95 !== undefined) {
			verdicts.liveFrameInterval = {
				status: liveP95 <= FRAME_INTERVAL_LIMIT_MS ? 'pass' : 'fail',
				value: liveP95,
				threshold: FRAME_INTERVAL_LIMIT_MS,
				unit: 'milliseconds'
			};
		}
		const longTasks = condition.metrics?.longTasksOver50Ms;
		const attribution = condition.metrics?.longTaskAttribution;
		verdicts.longTasks =
			longTasks === 0
				? { status: 'pass', value: 0, threshold: 0, unit: 'count' }
				: attribution === 'decorative'
					? { status: 'fail', value: longTasks, threshold: 0, unit: 'count' }
					: {
							status: 'requires-assessment',
							value: longTasks,
							threshold: 0,
							unit: 'count',
							attribution
						};
		return {
			...condition,
			completed: true,
			cpuTotalPercent: total.value,
			verdicts
		};
	});
	const hasFailure = evaluated.some((condition) =>
		Object.values(condition.verdicts).some((verdict) =>
			['fail', 'invalid', 'requires-assessment'].includes(verdict.status)
		)
	);
	return {
		status: hasFailure ? 'failed' : 'passed',
		conditions: evaluated,
		thresholds: {
			cpuIncrement: CPU_LIMITS,
			frameIntervalP95Ms: FRAME_INTERVAL_LIMIT_MS,
			longTasksOver50Ms: 0
		}
	};
}

function copyCompletedStages(report, checkpoint) {
	report.reusedStages = [];
	for (const stage of ['comparison', 'lifecycle', 'soak']) {
		if (checkpoint.stages?.[stage]?.status === 'passed') {
			report.stages[stage] = { ...checkpoint.stages[stage], reused: true };
			report.reusedStages.push(stage);
		}
	}
	report.conditions = checkpoint.conditions ?? [];
	report.reusedConditions = report.conditions
		.filter((condition) => condition.completed)
		.map((condition) => condition.name);
	report.lifecycle = checkpoint.lifecycle;
	report.soak = checkpoint.soak;
}

function saveCheckpoint(output, report) {
	writeProfileReport(`${output}.checkpoint.json`, {
		...report,
		artifactKind: 'checkpoint'
	});
}

export async function runFixtureProfile(options) {
	const fixture = JSON.parse(readFileSync(options.fixture, 'utf8'));
	const report = initialReport(options, fixture);
	report.compatibility = compatibilityFor(fixture, options);
	let checkpoint;
	if (options.resume) {
		const checkpointPath = `${options.output}.checkpoint.json`;
		if (!existsSync(checkpointPath)) {
			report.acceptance.reason = 'checkpoint-missing';
			report.stages.preflight = {
				status: 'failed',
				errors: [`Resume checkpoint not found: ${checkpointPath}`]
			};
			writeProfileReport(options.output, report);
			console.error(report.stages.preflight.errors[0]);
			return EXIT_CODES.invalidSetup;
		}
		checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
		if (checkpoint.schemaVersion !== REPORT_VERSION) {
			report.acceptance.reason = 'checkpoint-version-incompatible';
			report.stages.preflight = {
				status: 'failed',
				errors: [
					`Checkpoint schema ${checkpoint.schemaVersion ?? 'missing'} is incompatible with ${REPORT_VERSION}`
				]
			};
			writeProfileReport(options.output, report);
			console.error(report.stages.preflight.errors[0]);
			return EXIT_CODES.invalidSetup;
		}
	}
	const checks = fixture.preflight?.checks;
	if (!Array.isArray(checks))
		throw new Error('Fixture preflight.checks must be an array of deterministic checks');

	const errors = checks.filter((check) => check.status === 'fail').map((check) => check.message);
	report.stages.preflight = {
		status: errors.length ? 'failed' : 'passed',
		checks
	};
	if (errors.length) {
		report.stages.preflight.errors = errors;
		report.stages.comparison.status = 'blocked';
		report.acceptance.reason = 'invalid-setup';
		report.artifacts.push({ kind: 'report', path: options.output });
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		for (const error of errors) console.error(error);
		return EXIT_CODES.invalidSetup;
	}

	const compatible =
		!checkpoint ||
		JSON.stringify(checkpoint.compatibility) === JSON.stringify(report.compatibility);
	if (checkpoint && !compatible) {
		report.invalidatedStages = ['comparison', 'lifecycle', 'soak'];
		report.invalidationReasons = [
			'Checkpoint fixture, source, build, configuration or runtime identity changed'
		];
	}
	if (checkpoint && compatible) {
		copyCompletedStages(report, checkpoint);
		report.artifacts = checkpoint.artifacts ?? [];
	}
	saveCheckpoint(options.output, report);
	if (fixture.interruptAt?.startsWith('condition:')) {
		const interruptedCondition = fixture.interruptAt.slice('condition:'.length);
		const interruptedIndex = fixture.conditions?.findIndex(
			(condition) => condition.name === interruptedCondition
		);
		const completed =
			interruptedIndex > 0
				? fixture.conditions.slice(0, interruptedIndex).map((condition) => ({
						...condition,
						completed: true
					}))
				: [];
		report.conditions = completed;
		report.stages.comparison = {
			status: 'incomplete',
			interruptedCondition
		};
		report.stages.lifecycle.status = 'blocked';
		report.stages.soak.status = 'blocked';
		report.acceptance.reason = 'interrupted';
		report.artifacts = [
			{ kind: 'checkpoint', path: `${options.output}.checkpoint.json` },
			{ kind: 'report', path: options.output }
		];
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		return EXIT_CODES.incomplete;
	}
	const requiredStagesReused =
		report.stages.comparison.status === 'passed' &&
		(options.diagnostic
			? report.stages.lifecycle.status === 'passed'
			: report.stages.lifecycle.status === 'passed' && report.stages.soak.status === 'passed');
	if (requiredStagesReused) {
		if (options.diagnostic) {
			report.stages.soak = { status: 'skipped-diagnostic' };
			delete report.soak;
			report.acceptance.reason = 'diagnostic-incomplete';
		} else {
			report.acceptance.reason = 'fixture-replay-not-acceptance';
		}
		report.stages.report = { status: 'passed' };
		report.artifacts = [
			...report.artifacts.filter((artifact) => artifact.kind !== 'report'),
			{ kind: 'checkpoint', path: `${options.output}.checkpoint.json` },
			{ kind: 'report', path: options.output }
		];
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		return EXIT_CODES.pass;
	}

	const completedConditions = report.conditions.filter(
		(condition) =>
			condition.completed &&
			fixture.conditions?.some((candidate) => candidate.name === condition.name)
	);
	const completedNames = new Set(completedConditions.map((condition) => condition.name));
	const comparison = evaluateProfileConditions([
		...completedConditions,
		...(fixture.conditions ?? []).filter((condition) => !completedNames.has(condition.name))
	]);
	report.stages.comparison = {
		status: comparison.status,
		thresholds: comparison.thresholds,
		error: comparison.error
	};
	report.conditions = comparison.conditions ?? [];
	saveCheckpoint(options.output, report);
	if (comparison.status === 'incomplete' || comparison.status === 'invalid') {
		report.acceptance.reason = 'incomplete';
		writeProfileReport(options.output, report);
		return EXIT_CODES.incomplete;
	}
	if (comparison.status === 'failed') {
		report.stages.lifecycle.status = 'blocked';
		report.stages.soak.status = 'blocked';
		report.acceptance.reason = 'budget-failed';
		report.artifacts.push({ kind: 'report', path: options.output });
		writeProfileReport(options.output, report);
		return EXIT_CODES.acceptanceFailed;
	}

	const lifecycle = fixture.lifecycle;
	if (lifecycle?.status !== 'passed') {
		report.stages.lifecycle = {
			status: lifecycle?.status === 'failed' ? 'failed' : 'incomplete'
		};
		report.stages.soak.status = 'blocked';
		report.acceptance.reason = 'lifecycle-failed';
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		return lifecycle?.status === 'failed' ? EXIT_CODES.acceptanceFailed : EXIT_CODES.incomplete;
	}
	report.lifecycle = lifecycle;
	report.stages.lifecycle = { status: 'passed' };
	saveCheckpoint(options.output, report);

	if (options.diagnostic) {
		report.stages.soak = { status: 'skipped-diagnostic' };
		report.stages.report = { status: 'passed' };
		delete report.soak;
		report.acceptance.reason = 'diagnostic-incomplete';
		report.artifacts = [
			{ kind: 'checkpoint', path: `${options.output}.checkpoint.json` },
			{ kind: 'report', path: options.output }
		];
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		return EXIT_CODES.pass;
	}

	const soak = fixture.soak;
	if (soak?.status !== 'passed') {
		report.stages.soak = { status: soak?.status === 'failed' ? 'failed' : 'incomplete' };
		report.acceptance.reason = 'soak-failed';
		writeProfileReport(options.output, report);
		saveCheckpoint(options.output, report);
		return soak?.status === 'failed' ? EXIT_CODES.acceptanceFailed : EXIT_CODES.incomplete;
	}
	report.soak = soak;
	report.stages.soak = { status: 'passed' };
	report.stages.report = { status: 'passed' };
	report.acceptance.reason = 'fixture-replay-not-acceptance';
	report.artifacts = [
		{ kind: 'checkpoint', path: `${options.output}.checkpoint.json` },
		{ kind: 'report', path: options.output }
	];
	writeProfileReport(options.output, report);
	saveCheckpoint(options.output, report);
	return EXIT_CODES.pass;
}
