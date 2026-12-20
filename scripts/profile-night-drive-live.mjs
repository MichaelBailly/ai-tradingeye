// Hardware-sensitive evidence runner. Uses the isolated Electron entry, real controls,
// deterministic provider fixture, and public browser profiling facilities.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync
} from 'node:fs';
import { cpus, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright';
import { startFakeProviderServer } from '../e2e/desktop/fakeProviderServer.mjs';
import {
	EXIT_CODES,
	evaluateProfileConditions,
	parseProfileArgs,
	writeProfileReport
} from './profile-night-drive-control.mjs';

const options = parseProfileArgs(process.argv.slice(2));
const checkpointPath = `${options.output}.checkpoint.json`;
const schemaVersion = 1;
const abortController = new AbortController();
let interruptedSignal;

for (const signal of ['SIGINT', 'SIGTERM']) {
	process.once(signal, () => {
		interruptedSignal = signal;
		abortController.abort();
	});
}

async function sleep(milliseconds) {
	return delay(milliseconds, undefined, { signal: abortController.signal });
}

function initialReport() {
	return {
		schemaVersion,
		mode: options.diagnostic ? 'diagnostic' : 'acceptance',
		evidence: 'live',
		acceptance: { pass: false, reason: 'incomplete', manualReferenceRequired: true },
		environment: {
			cpu: cpus()[0]?.model ?? 'unknown',
			logicalCores: cpus().length,
			os: `${platform()} ${release()}`,
			node: process.version
		},
		provenance: {},
		configuration: {
			window: { width: 1280, height: 800 },
			devicePixelRatio: { requested: 1, tolerance: 0.01 },
			fixture: { id: 'fake-provider-dense-candles', instrument: 'KRAKEN:BTC/USD', timeframe: '1D' },
			indicators: { rsi: true, bollingerBands: true },
			conditions: ['normal', 'static', 'animated'],
			durations: options.diagnostic
				? { warmupSeconds: 0.5, idleSeconds: 2, hiddenSeconds: 2, cycleCount: 2, soakSeconds: 0 }
				: {
						warmupSeconds: 5,
						idleSeconds: 60,
						hiddenSeconds: 12,
						cycleCount: 8,
						soakSeconds: 180
					},
			thresholds: {
				staticIncrementalCpuPercentagePoints: 5,
				animatedIncrementalCpuPercentagePoints: 10,
				frameIntervalP95Milliseconds: 33,
				longTaskMilliseconds: 50
			},
			cpuUnit: '100% per fully utilized logical core; includes every app process category'
		},
		stages: {
			preflight: { status: 'pending' },
			comparison: { status: 'pending' },
			lifecycle: { status: 'pending' },
			soak: { status: 'pending' },
			report: { status: 'pending' }
		},
		conditions: [],
		lifecycle: [],
		artifacts: [],
		checkpoints: []
	};
}

const report = initialReport();

function persist(stage) {
	report.checkpoints.push({ stage, at: new Date().toISOString() });
	writeProfileReport(checkpointPath, { ...report, artifactKind: 'checkpoint' });
	writeProfileReport(options.output, report);
}

function failPreflight(id, message, detail) {
	report.stages.preflight = {
		status: 'failed',
		checks: [...(report.stages.preflight.checks ?? []), { id, status: 'fail', message, detail }],
		errors: [...(report.stages.preflight.errors ?? []), message]
	};
	report.acceptance.reason = 'invalid-setup';
	report.artifacts = [
		{ kind: 'checkpoint', path: checkpointPath },
		{ kind: 'report', path: options.output }
	];
	persist('preflight');
	console.error(message);
	return EXIT_CODES.invalidSetup;
}

function hashFile(hash, path) {
	const stats = lstat(path);
	if (stats.isSymbolicLink()) {
		hash.update(readlinkSync(path));
		return;
	}
	if (stats.isFile()) hash.update(readFileSync(path));
}

function lstat(path) {
	return lstatSync(path, { throwIfNoEntry: true });
}

function hashTree(root, hash) {
	for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name)
	)) {
		const path = join(root, entry.name);
		hash.update(path.slice(process.cwd().length + 1));
		if (entry.isDirectory()) hashTree(path, hash);
		else hashFile(hash, path);
	}
}

function fingerprintSources() {
	const hash = createHash('sha256');
	for (const path of ['package.json', 'bun.lock', 'scripts', 'desktop', 'e2e', 'src']) {
		const full = resolve(path);
		if (!existsSync(full)) continue;
		const stats = lstat(full);
		if (stats.isDirectory()) hashTree(full, hash);
		else hashFile(hash, full);
	}
	return hash.digest('hex');
}

function hashArtifacts() {
	const hash = createHash('sha256');
	for (const path of ['build', 'build-desktop-test/main.cjs', 'build-desktop-test/preload.cjs']) {
		const full = resolve(path);
		if (!existsSync(full)) continue;
		const stats = lstat(full);
		if (stats.isDirectory()) hashTree(full, hash);
		else hashFile(hash, full);
	}
	return hash.digest('hex');
}

function runBuild(command, args, description) {
	const result = spawnSync('bun', [command, ...args], { stdio: 'inherit' });
	return {
		...description,
		status: result.status === 0 ? 'pass' : 'fail',
		message: result.status === 0 ? undefined : `${description.message} (exit ${result.status ?? 1})`
	};
}

function compatibility() {
	return {
		source: report.provenance.sourceFingerprint,
		build: report.provenance.buildFingerprint,
		configuration: report.configuration,
		runtime: report.environment
	};
}

let app;
let fake;
let root;
let exitCode = EXIT_CODES.incomplete;
try {
	if (process.platform === 'linux' && !process.env.DISPLAY) {
		const xvfb = spawnSync(
			'xvfb-run',
			['-a', process.execPath, process.argv[1], ...process.argv.slice(2)],
			{
				stdio: 'inherit'
			}
		);
		if (xvfb.error)
			exitCode = failPreflight(
				'display',
				`A display is required; install xvfb-run or set DISPLAY (${xvfb.error.message})`
			);
		else exitCode = xvfb.status ?? EXIT_CODES.invalidSetup;
	} else {
		report.provenance.sourceFingerprint = fingerprintSources();
		const prerequisiteChecks = [
			{
				id: 'display',
				status: process.env.DISPLAY ? 'pass' : 'fail',
				observed: process.env.DISPLAY
			},
			{
				id: 'runtime-dependencies',
				status: existsSync(resolve('node_modules/electron')) ? 'pass' : 'fail',
				runtime: process.version
			}
		];
		const buildChecks = [
			runBuild('run', ['build:frontend'], {
				id: 'renderer-build',
				message: 'Renderer bundle failed to build'
			}),
			runBuild('run', ['build:test'], {
				id: 'isolated-test-build',
				message: 'Isolated Electron bundle failed to build'
			})
		];
		report.stages.preflight.checks = [...prerequisiteChecks, ...buildChecks];
		const failedBuild = report.stages.preflight.checks.find((check) => check.status === 'fail');
		if (failedBuild) {
			exitCode = failPreflight(failedBuild.id, failedBuild.message);
		} else {
			report.provenance.buildFingerprint = hashArtifacts();
			root = mkdtempSync(join(tmpdir(), 'night-drive-profile-'));
			fake = await startFakeProviderServer({ denseCandles: true });
			const env = {
				...process.env,
				TRADINGEYE_E2E_DATA_DIR: join(root, 'data'),
				TRADINGEYE_E2E_CONFIG_DIR: join(root, 'config'),
				TRADINGEYE_E2E_KRAKEN_URL: fake.krakenBaseUrl,
				TRADINGEYE_E2E_KRAKEN_WS_URL: fake.krakenWsUrl,
				TRADINGEYE_E2E_ALPACA_URL: fake.alpacaBaseUrl,
				TRADINGEYE_E2E_ALPACA_WS_URL: fake.alpacaWsUrl
			};
			mkdirSync(env.TRADINGEYE_E2E_CONFIG_DIR);
			const fixtureResponse = await fetch(`${fake.krakenBaseUrl}/0/public/AssetPairs`);
			if (!fixtureResponse.ok)
				throw new Error(`Fixture readiness failed with HTTP ${fixtureResponse.status}`);

			app = await _electron.launch({
				args: [
					resolve('build-desktop-test/main.cjs'),
					`--user-data-dir=${join(root, 'profile')}`,
					'--force-device-scale-factor=1'
				],
				env
			});
			const page = await app.firstWindow();
			const cdp = await page.context().newCDPSession(page);
			page.setDefaultTimeout(15_000);
			await app.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1280, height: 800 })
			);
			await page.setViewportSize({ width: 1280, height: 800 });
			await page.reload();
			await page.locator('canvas').waitFor();
			await page.waitForFunction(
				() =>
					Number(
						document
							.querySelector('[data-testid="desktop-chart-page"]')
							?.getAttribute('data-candle-count')
					) >= 100,
				undefined,
				{ timeout: 15_000 }
			);
			await page.getByRole('button', { name: /^Indicators/ }).click();
			await page.getByRole('checkbox', { name: 'RSI', exact: true }).check();
			await page.getByRole('checkbox', { name: 'Bollinger Bands', exact: true }).check();
			await page.keyboard.press('Escape');
			await page.getByRole('button', { name: 'Chart Settings', exact: true }).click();
			await page.getByRole('tab', { name: 'App Skin' }).click();
			await page.getByRole('checkbox', { name: 'Night Drive', exact: true }).uncheck();
			await page.getByRole('button', { name: 'Done', exact: true }).click();
			await sleep(1_000);

			const observed = await page.evaluate(() => {
				const chart = document.querySelector('[data-testid="desktop-chart-page"]');
				const canvas = document.querySelector('canvas');
				const rect = canvas.getBoundingClientRect();
				return {
					userAgent: navigator.userAgent,
					devicePixelRatio: devicePixelRatio,
					viewport: { width: innerWidth, height: innerHeight },
					canvas: {
						width: canvas.width,
						height: canvas.height,
						cssWidth: rect.width,
						cssHeight: rect.height
					},
					documentHidden: document.hidden,
					fixture: {
						instrument: chart.getAttribute('data-selected-instrument'),
						timeframe: chart.getAttribute('data-selected-timeframe'),
						loadedInstrument: chart.getAttribute('data-loaded-instrument'),
						loadedTimeframe: chart.getAttribute('data-loaded-timeframe'),
						candleCount: Number(chart.getAttribute('data-candle-count')),
						stale: chart.getAttribute('data-stale')
					}
				};
			});
			const nativeBounds = await app.evaluate(({ BrowserWindow }) => {
				const window = BrowserWindow.getAllWindows()[0];
				return { ...window.getBounds(), visible: window.isVisible() };
			});
			report.environment.browser = observed.userAgent;
			report.environment.electron = await app.evaluate(() => process.versions.electron);
			report.environment.requestedDevicePixelRatio = 1;
			report.environment.observedDevicePixelRatio = observed.devicePixelRatio;
			report.environment.window = {
				requested: report.configuration.window,
				observed: nativeBounds
			};
			report.environment.canvas = observed.canvas;
			report.environment.fixture = observed.fixture;

			const dprMatches = Math.abs(observed.devicePixelRatio - 1) <= 0.01;
			const canvasMatches =
				Math.abs(observed.canvas.width - observed.canvas.cssWidth * observed.devicePixelRatio) <=
					1 &&
				Math.abs(observed.canvas.height - observed.canvas.cssHeight * observed.devicePixelRatio) <=
					1;
			const geometryMatches =
				observed.viewport.width === 1280 &&
				observed.viewport.height === 800 &&
				nativeBounds.width === 1280 &&
				nativeBounds.height === 800;
			const fixtureMatches =
				observed.fixture.instrument === 'KRAKEN:BTC/USD' &&
				observed.fixture.timeframe === '1D' &&
				observed.fixture.loadedInstrument === observed.fixture.instrument &&
				observed.fixture.loadedTimeframe === observed.fixture.timeframe &&
				observed.fixture.candleCount >= 100 &&
				observed.fixture.stale !== 'true';

			await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
			await sleep(750);
			let nativeVisible = await app.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()[0].isVisible()
			);
			const minimizeAcknowledged = !nativeVisible;
			let documentHidden = await page.evaluate(() => document.hidden);
			let nativeHideFallbackUsed = false;
			if (nativeVisible || !documentHidden) {
				await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
				await sleep(500);
				nativeVisible = await app.evaluate(({ BrowserWindow }) =>
					BrowserWindow.getAllWindows()[0].isVisible()
				);
				documentHidden = await page.evaluate(() => document.hidden);
				nativeHideFallbackUsed = true;
			}
			const visibilityMatches = !nativeVisible && documentHidden;
			await app.evaluate(({ BrowserWindow }) => {
				const window = BrowserWindow.getAllWindows()[0];
				window.show();
				window.restore();
				window.focus();
			});
			await sleep(500);
			report.environment.visibility = {
				requested: 'native-window-hidden',
				nativeVisible,
				documentHidden,
				minimizeAcknowledged,
				nativeHideFallbackUsed,
				acceptanceLimits: nativeHideFallbackUsed
					? [
							'Native minimize acknowledgement was unavailable; hide fallback does not cover minimize lifecycle.'
						]
					: []
			};

			const runtimeChecks = [
				{ id: 'fixture-readiness', status: fixtureMatches ? 'pass' : 'fail' },
				{
					id: 'device-pixel-ratio',
					status: dprMatches ? 'pass' : 'fail',
					requested: 1,
					observed: observed.devicePixelRatio,
					tolerance: 0.01
				},
				{
					id: 'window-and-canvas-geometry',
					status: geometryMatches && canvasMatches ? 'pass' : 'fail',
					observed
				},
				{
					id: 'native-and-document-visibility',
					status: visibilityMatches ? 'pass' : 'fail',
					...report.environment.visibility
				}
			];
			report.stages.preflight.checks.push(...runtimeChecks);
			const failedRuntime = runtimeChecks.find((check) => check.status === 'fail');
			if (failedRuntime) {
				exitCode = failPreflight(
					failedRuntime.id,
					`Preflight ${failedRuntime.id} did not match the reference configuration`
				);
			} else {
				report.compatibility = compatibility();
				let checkpoint;
				if (options.resume) {
					if (!existsSync(checkpointPath))
						throw new Error(`Resume checkpoint not found: ${checkpointPath}`);
					checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
					if (checkpoint.schemaVersion !== schemaVersion)
						throw new Error(
							`Checkpoint schema ${checkpoint.schemaVersion ?? 'missing'} is incompatible with ${schemaVersion}`
						);
				}
				report.stages.preflight.status = 'passed';
				persist('preflight');
				await cdp.send('Performance.enable');

				if (options.resume) {
					if (JSON.stringify(checkpoint.compatibility) === JSON.stringify(report.compatibility)) {
						for (const stage of ['comparison', 'lifecycle', 'soak']) {
							if (checkpoint.stages?.[stage]?.status === 'passed') {
								report.stages[stage] = { ...checkpoint.stages[stage], reused: true };
								report.reusedStages = [...(report.reusedStages ?? []), stage];
							}
						}
						report.conditions = checkpoint.conditions ?? [];
						report.lifecycle = checkpoint.lifecycle ?? [];
						report.soak = checkpoint.soak;
						report.artifacts = checkpoint.artifacts ?? [];
					} else {
						report.invalidatedStages = ['comparison', 'lifecycle', 'soak'];
						report.invalidationReasons = [
							'Source, build, fixture, configuration, runtime or reference environment changed'
						];
					}
				}

				async function settings(skin, motion) {
					await page.getByRole('button', { name: 'Chart Settings', exact: true }).click();
					await page.getByRole('tab', { name: 'App Skin' }).click();
					await page.getByRole('checkbox', { name: 'Night Drive', exact: true }).setChecked(skin);
					await page
						.getByRole('checkbox', { name: 'Animate effects', exact: true })
						.setChecked(motion);
					await page.getByRole('button', { name: 'Done', exact: true }).click();
					await page.mouse.move(10, 790);
				}

				async function processMetrics() {
					return app.evaluate(({ app }) =>
						app.getAppMetrics().map((metric) => ({
							pid: metric.pid,
							type: metric.type,
							cpu: metric.cpu.cumulativeCPUUsage,
							rss: metric.memory.workingSetSize
						}))
					);
				}

				function cpuDifference(before, after, seconds) {
					const beforePids = new Set(before.map((metric) => metric.pid));
					const afterPids = new Set(after.map((metric) => metric.pid));
					const missing = before.filter((metric) => !afterPids.has(metric.pid));
					const restarted = after.filter((metric) => !beforePids.has(metric.pid));
					if (missing.length || restarted.length)
						return {
							valid: false,
							reason: `Process accounting changed (missing: ${missing.map((m) => `${m.type}:${m.pid}`).join(', ') || 'none'}; new: ${restarted.map((m) => `${m.type}:${m.pid}`).join(', ') || 'none'})`,
							processes: []
						};
					return {
						valid: true,
						processes: after.map((metric) => ({
							...metric,
							cpuPercent:
								(100 * (metric.cpu - before.find((item) => item.pid === metric.pid).cpu)) / seconds
						}))
					};
				}

				async function traceStart() {
					await cdp.send('Tracing.start', {
						categories: 'devtools.timeline,toplevel',
						transferMode: 'ReturnAsStream'
					});
				}

				async function traceStop() {
					const complete = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
					await cdp.send('Tracing.end');
					const { stream } = await complete;
					let raw = '';
					while (true) {
						const chunk = await cdp.send('IO.read', { handle: stream });
						raw += chunk.data;
						if (chunk.eof) break;
					}
					await cdp.send('IO.close', { handle: stream });
					const events = JSON.parse(raw).traceEvents;
					return {
						paintEvents: events
							.filter((event) => event.name === 'Paint')
							.map((event) => ({ ts: event.ts, durationMs: (event.dur ?? 0) / 1000 })),
						longTasks: events
							.filter((event) => event.name === 'RunTask' && event.dur > 50_000)
							.map((event) => ({ ts: event.ts, ms: event.dur / 1000 })),
						animationFrames: events.filter((event) => event.name === 'FireAnimationFrame').length
					};
				}

				async function captureFrames(durationSeconds) {
					await page.evaluate(() => {
						window.profileFrames = [];
						window.profileLongTasks = [];
						window.profileObserver = new PerformanceObserver((list) =>
							window.profileLongTasks.push(...list.getEntries().map((entry) => entry.duration))
						);
						window.profileObserver.observe({ type: 'longtask' });
						let last = performance.now();
						window.profileRunning = true;
						function frame(now) {
							window.profileFrames.push(now - last);
							last = now;
							if (window.profileRunning) requestAnimationFrame(frame);
						}
						requestAnimationFrame(frame);
					});
					const iterations = options.diagnostic ? 8 : 50;
					await page.mouse.move(600, 300);
					for (let index = 0; index < iterations; index++) {
						await page.mouse.wheel(0, index % 2 ? 40 : -40);
						await page.mouse.down();
						await page.mouse.move(600 + (index % 2 ? 30 : -30), 300, { steps: 2 });
						await page.mouse.up();
						if (options.diagnostic) await sleep((durationSeconds * 1_000) / iterations);
					}
					return page.evaluate(() => {
						window.profileRunning = false;
						window.profileObserver.disconnect();
						const values = window.profileFrames.slice(1).sort((a, b) => a - b);
						return {
							samples: values.length,
							p95: values.length ? values[Math.floor(values.length * 0.95)] : Number.NaN,
							longTasks: window.profileLongTasks
						};
					});
				}

				async function measureLiveUpdates() {
					await page.mouse.move(10, 790);
					await page.evaluate(() => {
						window.liveFrames = [];
						let last = performance.now();
						window.liveRunning = true;
						function frame(now) {
							window.liveFrames.push(now - last);
							last = now;
							if (window.liveRunning) requestAnimationFrame(frame);
						}
						requestAnimationFrame(frame);
					});
					const updates = options.diagnostic ? 10 : 50;
					for (let index = 0; index < updates; index++) {
						const time = Math.floor(Date.now() / 86400000) * 86400;
						const response = await fetch(`${fake.controlBaseUrl}/ws/push`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({
								channel: 'ohlc',
								type: 'update',
								data: [
									{
										symbol: 'BTC/USD',
										interval: 1440,
										interval_begin: new Date(time * 1000).toISOString(),
										timestamp: new Date().toISOString(),
										open: 45500,
										high: 46000,
										low: 45000,
										close: 45500 + index,
										volume: 300,
										vwap: 45500,
										trades: 20
									}
								]
							})
						});
						if (!response.ok)
							throw new Error(`Live fixture update failed: HTTP ${response.status}`);
						await sleep(options.diagnostic ? 50 : 100);
					}
					return page.evaluate(() => {
						window.liveRunning = false;
						const values = window.liveFrames.slice(1).sort((a, b) => a - b);
						return {
							samples: values.length,
							p95: values.length ? values[Math.floor(values.length * 0.95)] : Number.NaN
						};
					});
				}

				const conditionDefinitions = [
					['normal', false, false],
					['static', true, false],
					['animated', true, true]
				];
				const needsComparison = report.stages.comparison.status !== 'passed';
				if (needsComparison) {
					report.stages.comparison.status = 'running';
					persist('comparison-started');
					const completedConditions = new Set(report.conditions.map((condition) => condition.name));
					for (const [name, skin, motion] of conditionDefinitions) {
						if (completedConditions.has(name)) continue;
						console.log(`${name}: warm-up`);
						await page.reload();
						await page.locator('canvas').waitFor();
						await settings(skin, motion);
						await page.mouse.move(600, 300);
						await page.mouse.wheel(0, 300);
						await sleep(report.configuration.durations.warmupSeconds * 1_000);
						console.log(`${name}: idle measurement`);
						await traceStart();
						const before = await processMetrics();
						const begin = performance.now();
						await sleep(report.configuration.durations.idleSeconds * 1_000);
						const seconds = (performance.now() - begin) / 1000;
						const cpu = cpuDifference(before, await processMetrics(), seconds);
						const trace = await traceStop();
						const screenshot = `${options.output}.${name}.png`;
						await page.screenshot({ path: screenshot });
						report.artifacts.push({ kind: `${name}-screenshot`, path: resolve(screenshot) });
						const interactive = await captureFrames(2);
						const live = await measureLiveUpdates();
						const longTasks = [
							...trace.longTasks.map((task) => task.ms),
							...interactive.longTasks
						].filter((duration) => duration > 50);
						const geometry = await page.evaluate(() => {
							const chart = document.querySelector('[data-testid="desktop-chart-page"]');
							const canvas = document.querySelector('canvas');
							return {
								candleCount: Number(chart.getAttribute('data-candle-count')),
								canvas: { width: canvas.width, height: canvas.height }
							};
						});
						report.conditions.push({
							name,
							completed: true,
							seconds,
							metrics: {
								cpu: cpu.processes,
								processAccounting: cpu.valid
									? { status: 'pass' }
									: { status: 'invalid', reason: cpu.reason },
								frameIntervalP95Ms: Math.max(interactive.p95, live.p95),
								interactive,
								live,
								longTasksOver50Ms: longTasks.length,
								longTaskAttribution: longTasks.length ? 'unresolved' : 'none'
							},
							geometry,
							trace
						});
						persist(`condition:${name}`);
					}
					const evaluation = evaluateProfileConditions(report.conditions);
					report.conditions = evaluation.conditions;
					report.stages.comparison = {
						status: evaluation.status,
						thresholds: evaluation.thresholds
					};
					persist('comparison');
				}

				if (report.stages.comparison.status !== 'passed') {
					report.stages.lifecycle.status = 'blocked';
					report.stages.soak.status = 'blocked';
					report.acceptance.reason =
						report.stages.comparison.status === 'failed' ? 'budget-failed' : 'incomplete';
					exitCode =
						report.stages.comparison.status === 'failed'
							? EXIT_CODES.acceptanceFailed
							: EXIT_CODES.incomplete;
					persist('comparison-failed');
				} else if (options.diagnostic) {
					report.stages.lifecycle = { status: 'skipped-diagnostic' };
					report.stages.soak = { status: 'skipped-diagnostic' };
					report.stages.report = { status: 'passed' };
					report.acceptance.reason = 'diagnostic-incomplete';
					exitCode = EXIT_CODES.pass;
					persist('diagnostic-report');
				} else if (report.stages.lifecycle.status !== 'passed') {
					console.log('lifecycle: visibility, toggles, and paused state');
					report.stages.lifecycle.status = 'running';
					persist('lifecycle-started');
					await settings(true, true);
					await page.waitForFunction(
						() =>
							document
								.getAnimations()
								.some(
									(animation) =>
										animation.playState === 'running' && !(animation instanceof CSSTransition)
								),
						undefined,
						{ timeout: 15_000 }
					);
					await cdp.send('HeapProfiler.collectGarbage');
					report.resourcesBeforeLifecycle = await cdp.send('Memory.getDOMCounters');
					if (report.environment.visibility.minimizeAcknowledged)
						await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
					else await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
					await sleep(500);
					const hiddenAnimationCount = await page.evaluate(() => document.getAnimations().length);
					report.lifecycle.push({
						name: 'native-hide',
						fallbackUsed: report.environment.visibility.nativeHideFallbackUsed,
						nativeVisible: await app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0].isVisible()
						),
						documentHidden: await page.evaluate(() => document.hidden),
						hiddenAnimationCount
					});
					await traceStart();
					await sleep(report.configuration.durations.hiddenSeconds * 1_000);
					report.hiddenTrace = await traceStop();
					await app.evaluate(({ BrowserWindow }) => {
						const window = BrowserWindow.getAllWindows()[0];
						window.restore();
						window.show();
						window.focus();
					});
					await sleep(500);
					for (let index = 0; index < report.configuration.durations.cycleCount; index++) {
						await settings(false, false);
						await settings(true, true);
					}
					await settings(true, false);
					await sleep(500);
					const pausedAnimationCount = await page.evaluate(() => document.getAnimations().length);
					await cdp.send('HeapProfiler.collectGarbage');
					report.resourcesAfterLifecycle = await cdp.send('Memory.getDOMCounters');
					report.lifecycle.push({
						name: 'toggle-cycles-and-pause',
						cycles: report.configuration.durations.cycleCount,
						pausedAnimationCount
					});
					report.stages.lifecycle = {
						status: hiddenAnimationCount === 0 && pausedAnimationCount === 0 ? 'passed' : 'failed',
						checks: report.lifecycle
					};
					persist('lifecycle');
				}

				if (
					!options.diagnostic &&
					report.stages.comparison.status === 'passed' &&
					report.stages.lifecycle.status === 'failed'
				) {
					report.stages.soak.status = 'blocked';
					report.acceptance.reason = 'lifecycle-failed';
					exitCode = EXIT_CODES.acceptanceFailed;
					persist('lifecycle-failed');
				} else if (
					!options.diagnostic &&
					report.stages.comparison.status === 'passed' &&
					report.stages.lifecycle.status === 'passed'
				) {
					if (report.stages.soak.status !== 'passed') {
						console.log('resource soak: warm-up and samples');
						report.stages.soak.status = 'running';
						persist('soak-started');
						await settings(true, true);
						const before = await processMetrics();
						const start = performance.now();
						await traceStart();
						const memorySamples = [];
						for (let index = 0; index < 6; index++) {
							await sleep((report.configuration.durations.soakSeconds / 6) * 1_000);
							memorySamples.push({
								seconds: (performance.now() - start) / 1000,
								processes: await processMetrics()
							});
							report.soak = {
								status: 'incomplete',
								seconds: (performance.now() - start) / 1000,
								memorySamples
							};
							persist(`soak-sample:${index + 1}`);
						}
						const trace = await traceStop();
						report.soak = {
							status: 'passed',
							seconds: (performance.now() - start) / 1000,
							before,
							after: await processMetrics(),
							memorySamples,
							trace
						};
						await cdp.send('HeapProfiler.collectGarbage');
						report.resourcesAfterSoak = await cdp.send('Memory.getDOMCounters');
						report.stages.soak = { status: 'passed' };
						persist('soak');
					}
					report.stages.report = { status: 'passed' };
					report.acceptance = {
						pass: true,
						reason: 'acceptance-passed',
						manualReferenceRequired: true
					};
					exitCode = EXIT_CODES.pass;
					persist('report');
				}
			}
		}
	}
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(message);
	const invalidResume =
		options.resume &&
		(message.startsWith('Resume checkpoint not found:') ||
			message.startsWith('Checkpoint schema ') ||
			message.includes('checkpoint'));
	const runningStage = ['soak', 'lifecycle', 'comparison', 'preflight'].find(
		(stage) =>
			report.stages[stage].status === 'running' || report.stages[stage].status === 'pending'
	);
	if (runningStage) {
		report.stages[runningStage] = {
			...report.stages[runningStage],
			status: interruptedSignal ? 'incomplete' : 'failed',
			error: interruptedSignal ? `Interrupted by ${interruptedSignal}` : message
		};
	}
	report.acceptance.reason = invalidResume
		? 'checkpoint-incompatible'
		: interruptedSignal
			? 'interrupted'
			: 'incomplete';
	report.artifacts = [
		{ kind: 'checkpoint', path: checkpointPath },
		{ kind: 'report', path: options.output }
	];
	exitCode = invalidResume ? EXIT_CODES.invalidSetup : EXIT_CODES.incomplete;
	if (invalidResume) writeProfileReport(options.output, report);
	else persist('interrupted');
} finally {
	if (app) await app.close().catch(() => {});
	if (fake) await fake.close().catch(() => {});
	if (root) rmSync(root, { recursive: true, force: true });
}

console.log(options.output);
process.exitCode = exitCode;
