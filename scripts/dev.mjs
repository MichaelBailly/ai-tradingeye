import electron from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const server = await createServer();
await server.listen();
mkdirSync('node_modules/.vite', { recursive: true });

// Electron-based editors can pass this flag through their integrated terminals.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

let child;
let inputs = new Set();
let retryBuild = false;
let restart = false;
let stopping = false;
let timer;

function launch() {
	child = spawn(electron, ['.', '--dev'], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env });
	console.log('[dev] Electron PID', child.pid);
	child.once('error', (error) => {
		console.error(error);
		process.exitCode = 1;
	});
	child.once('close', (code) => {
		child = undefined;
		if (restart && !stopping) {
			restart = false;
			launch();
		} else {
			process.exitCode ??= code ?? 1;
			stop();
		}
	});
}

function stop() {
	stopping = true;
	clearTimeout(timer);
	void server.close();
	if (child?.connected) child.send('close');
}

function rebuild() {
	// Serialize the short Bun builds. Never close a working window on a syntax error.
	const meta = 'node_modules/.vite/desktop-inputs.json';
	const result = spawnSync('bun', ['run', 'build:main', '--metafile=' + meta], {
		stdio: 'inherit'
	});
	if (result.error) throw result.error;
	retryBuild = result.status !== 0;
	if (retryBuild) {
		console.error('[dev] Desktop build failed. Waiting for the next edit.');
		return;
	}
	const graph = JSON.parse(readFileSync(meta, 'utf8'));
	inputs = new Set(Object.keys(graph.inputs).map((file) => resolve(file)));
	if (!child) launch();
	else if (child.connected) {
		restart = true;
		child.send('close');
	}
}

server.watcher.on('all', (event, file) => {
	if (stopping || !['add', 'change', 'unlink'].includes(event)) return;
	if (!inputs.has(resolve(file)) && !(retryBuild && /\.[cm]?[jt]s$/.test(file))) return;
	clearTimeout(timer);
	timer = setTimeout(rebuild, 100);
});
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
rebuild();
