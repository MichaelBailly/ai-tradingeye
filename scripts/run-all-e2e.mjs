import { spawnSync } from 'node:child_process';
import process from 'node:process';

function runNpmScript(scriptName) {
	const result = spawnSync('npm', ['run', scriptName], {
		stdio: 'inherit',
		shell: process.platform === 'win32'
	});
	if (result.error) {
		throw result.error;
	}
	return result.status ?? 1;
}

const uiStatus = runNpmScript('test:e2e:ui');
const desktopStatus = runNpmScript('test:e2e:desktop');

if (uiStatus !== 0 || desktopStatus !== 0) {
	console.error(
		`[test:e2e] Aggregate E2E failed (test:e2e:ui=${uiStatus}, test:e2e:desktop=${desktopStatus})`
	);
	process.exit(1);
}
