import { start } from '../../desktop/shell.ts';
const env = process.env;
let release,
	gate,
	held = 0;
start({
	data: env.TRADINGEYE_E2E_DATA_DIR,
	config: env.TRADINGEYE_E2E_CONFIG_DIR,
	network: {
		fetch: (input, init) => {
			const url = new URL(input);
			if (url.hostname === 'support.kraken.com')
				return Promise.resolve(new Response('', { status: 404 }));
			const base = url.hostname.endsWith('.okx.com')
				? new URL('/okx/' + url.hostname.split('.')[0], env.TRADINGEYE_E2E_CONTROL_URL).href
				: url.hostname.includes('kraken')
					? env.TRADINGEYE_E2E_KRAKEN_URL
					: env.TRADINGEYE_E2E_ALPACA_URL;
			return fetch(base + url.pathname + url.search, init);
		},
		okxWebSocketFactory: (url) =>
			new WebSocket(
				new URL('/okx/ws?host=' + new URL(url).hostname, env.TRADINGEYE_E2E_KRAKEN_WS_URL)
			),
		krakenWebSocketFactory: () => new WebSocket(env.TRADINGEYE_E2E_KRAKEN_WS_URL),
		alpacaWebSocketFactory: (url) =>
			new WebSocket(env.TRADINGEYE_E2E_ALPACA_WS_URL + '/' + url.split('/').at(-1))
	},
	async intercept(cmd, args, run) {
		if (cmd === 'e2e_set_hold_writes') {
			if (args.hold)
				gate = new Promise((resolve) => {
					release = resolve;
				});
			else {
				release?.();
				gate = null;
			}
			return null;
		}
		if (cmd === 'e2e_get_write_gate_status') return { heldWrites: held, inFlightWrites: held };
		if (gate && cmd === 'save_preferences') {
			held++;
			await gate;
			held--;
		}
		return run();
	}
});
