import http from 'node:http';

/**
 * Deterministic local fake Data Provider server for isolated desktop E2E runs.
 * Binds to 127.0.0.1:0 so parallel runs never collide and zero public network calls occur.
 */
export async function startFakeProviderServer() {
	const server = http.createServer((req, res) => {
		const url = req.url ?? '/';
		res.setHeader('content-type', 'application/json');

		if (url === '/health') {
			res.writeHead(200);
			res.end(JSON.stringify({ ok: true }));
			return;
		}

		if (url.startsWith('/kraken/')) {
			res.writeHead(200);
			res.end(JSON.stringify({ error: [], result: {} }));
			return;
		}

		if (url.startsWith('/alpaca/')) {
			res.writeHead(200);
			res.end(JSON.stringify({ bars: {} }));
			return;
		}

		res.writeHead(404);
		res.end(JSON.stringify({ error: 'not_found' }));
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});

	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	const baseUrl = `http://127.0.0.1:${port}`;

	return {
		port,
		baseUrl,
		krakenBaseUrl: `${baseUrl}/kraken`,
		alpacaBaseUrl: `${baseUrl}/alpaca`,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
			})
	};
}
