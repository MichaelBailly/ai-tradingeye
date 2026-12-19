import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = Number(
	portIndex >= 0 && args[portIndex + 1]
		? args[portIndex + 1]
		: (process.env.PLAYWRIGHT_PORT ?? 4173)
);
const rootDir = path.resolve(process.cwd(), 'build-desktop');

if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
	console.error(
		`[serve-desktop-spa] Missing ${path.join(rootDir, 'index.html')}. Run "bun run build:frontend" first.`
	);
	process.exit(1);
}

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2'
};

const server = http.createServer((req, res) => {
	const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
	const decodedPath = decodeURIComponent(reqUrl.pathname);
	const candidate = path.resolve(rootDir, '.' + decodedPath);
	const isInsideRoot = candidate === rootDir || candidate.startsWith(rootDir + path.sep);

	let targetFile = path.join(rootDir, 'index.html');
	if (isInsideRoot && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
		targetFile = candidate;
	}

	const ext = path.extname(targetFile).toLowerCase();
	const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
	res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
	fs.createReadStream(targetFile).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
	console.log(`[serve-desktop-spa] Serving ${rootDir} on http://127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		server.close(() => process.exit(0));
	});
}
