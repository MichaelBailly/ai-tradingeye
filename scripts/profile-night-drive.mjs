// Hardware-sensitive evidence runner. Uses only the isolated Electron entry, real
// controls, deterministic provider fixture, and public browser profiling facilities.
import { _electron } from 'playwright';
import { startFakeProviderServer } from '../e2e/desktop/fakeProviderServer.mjs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
if (process.platform === 'linux' && !process.env.DISPLAY) {
	process.exit(
		spawnSync('xvfb-run', ['-a', process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' })
			.status ?? 1
	);
}
const root = mkdtempSync(join(tmpdir(), 'night-drive-profile-'));
const fake = await startFakeProviderServer({ denseCandles: true });
const env = {
	...process.env,
	TRADINGEYE_E2E_DATA_DIR: join(root, 'data'),
	TRADINGEYE_E2E_CONFIG_DIR: join(root, 'config'),
	TRADINGEYE_E2E_KRAKEN_URL: fake.krakenBaseUrl,
	TRADINGEYE_E2E_KRAKEN_WS_URL: fake.krakenWsUrl,
	TRADINGEYE_E2E_ALPACA_URL: fake.alpacaBaseUrl,
	TRADINGEYE_E2E_ALPACA_WS_URL: fake.alpacaWsUrl
};
const results = {
	environment: {
		cpu: cpus()[0].model,
		logicalCores: cpus().length,
		os: platform() + ' ' + release(),
		node: process.version
	},
	conditions: [],
	lifecycle: []
};
let app;
try {
	mkdirSync(env.TRADINGEYE_E2E_CONFIG_DIR);
	app = await _electron.launch({
		args: [
			resolve('build-desktop-test/main.cjs'),
			'--user-data-dir=' + join(root, 'profile'),
			'--force-device-scale-factor=1'
		],
		env
	});
	const page = await app.firstWindow();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		width: 1280,
		height: 800,
		deviceScaleFactor: 1,
		mobile: false
	});
	await page.reload();
	page.setDefaultTimeout(15000);
	await page.locator('canvas').waitFor();
	await page.getByRole('button', { name: /^Indicators/ }).click();
	await page.getByRole('checkbox', { name: 'RSI', exact: true }).check();
	await page.getByRole('checkbox', { name: 'Bollinger Bands', exact: true }).check();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Chart Settings', exact: true }).click();
	await page.getByRole('tab', { name: 'App Skin' }).click();
	await page.getByRole('checkbox', { name: 'Night Drive', exact: true }).check();
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await delay(1000);
	results.environment.browser = await page.evaluate(() => ({
		userAgent: navigator.userAgent,
		dpr: devicePixelRatio,
		width: innerWidth,
		height: innerHeight
	}));
	results.environment.electron = await app.evaluate(() => process.versions.electron);
	await cdp.send('Performance.enable');
	async function settings(skin, motion) {
		await page.getByRole('button', { name: 'Chart Settings', exact: true }).click();
		await page.getByRole('tab', { name: 'App Skin' }).click();
		await page.getByRole('checkbox', { name: 'Night Drive', exact: true }).setChecked(skin);
		await page.getByRole('checkbox', { name: 'Animate effects', exact: true }).setChecked(motion);
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await page.mouse.move(10, 790); // keep crosshair outside plot
	}
	async function metrics() {
		return app.evaluate(({ app }) =>
			app.getAppMetrics().map((m) => ({
				pid: m.pid,
				type: m.type,
				cpu: m.cpu.cumulativeCPUUsage,
				rss: m.memory.workingSetSize
			}))
		);
	}
	function difference(a, b, seconds) {
		return b.map((m) => ({
			...m,
			cpuPercent: (100 * (m.cpu - (a.find((n) => n.pid === m.pid)?.cpu ?? m.cpu))) / seconds
		}));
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
			const r = await cdp.send('IO.read', { handle: stream });
			raw += r.data;
			if (r.eof) break;
		}
		await cdp.send('IO.close', { handle: stream });
		const events = JSON.parse(raw).traceEvents;
		return {
			paintEvents: events
				.filter((e) => e.name === 'Paint')
				.map((e) => ({ ts: e.ts, durationMs: (e.dur ?? 0) / 1000, clip: e.args?.data?.clip })),
			longTasks: events
				.filter((e) => e.name === 'RunTask' && e.dur > 50000)
				.map((e) => ({ ts: e.ts, ms: e.dur / 1000 })),
			animationFrames: events.filter((e) => e.name === 'FireAnimationFrame').length
		};
	}
	for (const [name, skin, motion] of [
		['normal', false, false],
		['static', true, false],
		['animated', true, true]
	]) {
		await settings(skin, motion);
		await page.mouse.move(600, 300);
		await page.mouse.wheel(0, 300);
		await delay(1000);
		await page.mouse.move(10, 790);
		await delay(5000);
		const before = await metrics();
		const begin = performance.now();
		await traceStart();
		await delay(60000);
		const trace = await traceStop();
		const elapsed = (performance.now() - begin) / 1000;
		const cpu = difference(before, await metrics(), elapsed);
		await page.screenshot({ path: join(root, name + '.png') });
		const geometry = await page.evaluate(() => ({
			candleCount: document
				.querySelector('[data-testid="desktop-chart-page"]')
				.getAttribute('data-candle-count'),
			canvas: {
				width: document.querySelector('canvas').width,
				height: document.querySelector('canvas').height
			}
		}));
		// Interactive measurement: dense Candles, all Indicators, real pan/zoom input.
		await page.evaluate(() => {
			window.profileFrames = [];
			window.profileLongTasks = [];
			window.profileObserver = new PerformanceObserver((list) =>
				window.profileLongTasks.push(...list.getEntries().map((e) => e.duration))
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
		await page.mouse.move(600, 300);
		for (let i = 0; i < 50; i++) {
			await page.mouse.wheel(0, i % 2 ? 40 : -40);
			await page.mouse.down();
			await page.mouse.move(600 + (i % 2 ? 30 : -30), 300, { steps: 2 });
			await page.mouse.up();
		}
		const interactive = await page.evaluate(() => {
			window.profileRunning = false;
			window.profileObserver.disconnect();
			const values = window.profileFrames.slice(1).sort((a, b) => a - b);
			return {
				samples: values.length,
				p95: values[Math.floor(values.length * 0.95)],
				longTasks: window.profileLongTasks
			};
		});
		// Live updates remain real provider traffic, separately from decorative motion.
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
		for (let i = 0; i < 50; i++) {
			const time = Math.floor(Date.now() / 86400000) * 86400;
			await fetch(fake.controlBaseUrl + '/ws/push', {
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
							close: 45500 + i,
							volume: 300,
							vwap: 45500,
							trades: 20
						}
					]
				})
			});
			await delay(100);
		}
		const live = await page.evaluate(() => {
			window.liveRunning = false;
			const values = window.liveFrames.slice(1).sort((a, b) => a - b);
			return { samples: values.length, p95: values[Math.floor(values.length * 0.95)] };
		});
		results.conditions.push({ name, seconds: elapsed, cpu, geometry, trace, interactive, live });
		writeFileSync(
			resolve(process.argv[2] ?? 'night-drive-profile.json'),
			JSON.stringify(results, null, 2)
		);
		console.log(
			name,
			JSON.stringify({
				cpu: cpu.map((m) => ({ type: m.type, percent: m.cpuPercent })),
				interactive,
				live,
				paints: trace.paintEvents.length
			})
		);
		// Restore identical Viewport and stationary provider data before next condition.
		await page.reload();
		await page.locator('canvas').waitFor();
	}
	// Public DOM animation inspection plus native hide/minimize, no production hooks.
	await cdp.send('HeapProfiler.collectGarbage');
	results.resourcesBefore = await cdp.send('Memory.getDOMCounters');
	await settings(true, true);
	await page.waitForFunction(
		() =>
			document
				.getAnimations()
				.some((a) => a.playState === 'running' && !(a instanceof CSSTransition)),
		undefined,
		{ timeout: 15000 }
	);
	assert.ok(
		await page.evaluate(() => document.getAnimations().some((a) => a.playState === 'running')),
		'Eye should be active'
	);
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
	await delay(500);
	if (!(await page.evaluate(() => document.hidden))) {
		results.lifecycle.push(
			'No window manager acknowledged minimize; used native BrowserWindow.hide'
		);
		await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
		await delay(500);
	}
	assert.equal(
		await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
		false
	);
	assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
	results.lifecycle.push('Minimize cancels all decorative animations');
	await traceStart();
	await delay(12000);
	results.hiddenTrace = await traceStop();
	await app.evaluate(({ BrowserWindow }) => {
		const w = BrowserWindow.getAllWindows()[0];
		w.restore();
		w.show();
	});
	await delay(500);
	for (let i = 0; i < 8; i++) {
		await settings(false, false);
		await settings(true, true);
	}
	await settings(true, false);
	await delay(500);
	assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
	results.lifecycle.push('Eight skin cycles followed by pause leave no animations');
	await traceStart();
	await delay(12000);
	results.pausedTrace = await traceStop();
	await cdp.send('HeapProfiler.collectGarbage');
	results.resourcesAfterCycles = await cdp.send('Memory.getDOMCounters');
	await settings(true, true);
	const soakBefore = await metrics();
	const soakStart = performance.now();
	await traceStart();
	const memorySamples = [];
	for (let i = 0; i < 6; i++) {
		await delay(30000);
		memorySamples.push({
			seconds: (performance.now() - soakStart) / 1000,
			processes: await metrics()
		});
	}
	const soakTrace = await traceStop();
	results.soak = {
		memorySamples,
		seconds: (performance.now() - soakStart) / 1000,
		before: soakBefore,
		after: await metrics(),
		trace: soakTrace
	};
	await cdp.send('HeapProfiler.collectGarbage');
	results.resourcesAfterSoak = await cdp.send('Memory.getDOMCounters');
	console.log('soak complete');
	const output = resolve(process.argv[2] ?? 'night-drive-profile.json');
	writeFileSync(output, JSON.stringify(results, null, 2));
	// Keep comparison captures alongside the raw results.
	const { copyFileSync } = await import('node:fs');
	for (const name of ['normal', 'static', 'animated'])
		copyFileSync(join(root, name + '.png'), output + '.' + name + '.png');
	console.log(output);
} finally {
	await app?.close();
	await fake.close();
	rmSync(root, { recursive: true, force: true });
}
