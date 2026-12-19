import electron from 'electron';
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
// Electron-based editors can pass this flag through their integrated terminals.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', '--dev'], { stdio: 'inherit', env });
child.on('exit', async (code) => {
	await server.close();
	process.exit(code ?? 1);
});
