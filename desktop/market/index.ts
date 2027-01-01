import { createOkxSnapshots } from './okx/snapshots.ts';
import { MAX_EXPRESSION_INSTRUMENTS } from '#lib/expressions/index.ts';
import { isIpcError } from '#lib/ipc/client.ts';
import type { DesktopCommands, DesktopHandlers } from '#lib/ipc/types.ts';
import type { OkxRegion, DataProvider, CandlesResponse } from '#lib/types/market.ts';
import type { DatabaseSync } from 'node:sqlite';
import { filterAndRankInstruments } from '#lib/instruments/ranking.ts';
import { isAlpacaStock, isTimeframe, parseInstrumentId } from '#lib/types/market.ts';
import type { AlpacaDataFeed, IpcErrorCode, LiveFrame, LiveToken } from '#lib/ipc/types.ts';
import { createKrakenLiveHub, type KrakenLiveHub } from './kraken/liveHub.ts';
import { createAlpacaConfig } from './alpaca/config.ts';
import { AlpacaApiError } from './alpaca/client.ts';
import { createOkxProvider } from './providers/okx.ts';
import { createOtherProviders, createProviderRegistry } from './providers/registry.ts';
import type { WebSocketFactory } from './providers/transport.ts';
import { createCandleService } from './candles/service.ts';
import { createInstrumentService } from './instruments/service.ts';
import { createDelivery } from './delivery.ts';

interface Settings {
	keyId: string;
	secretKey: string;
	feed: AlpacaDataFeed;
	paper: boolean;
}

interface Transport {
	fetch?: typeof fetch;
	krakenWebSocketFactory?: WebSocketFactory;
	okxWebSocketFactory?: WebSocketFactory;
	okxWebSocketUrl?: string;
	alpacaWebSocketFactory?: WebSocketFactory;
}

function fail(code: IpcErrorCode, message: string): never {
	throw Object.assign(new Error(message), { code });
}

function readToken(value: unknown): LiveToken {
	if (
		value &&
		typeof value === 'object' &&
		'id' in value &&
		typeof value.id === 'string' &&
		value.id &&
		!/\s/.test(value.id) &&
		value.id.length <= 128 &&
		'generation' in value &&
		typeof value.generation === 'number' &&
		Number.isSafeInteger(value.generation) &&
		value.generation > 0
	) {
		return { id: value.id, generation: value.generation };
	}
	fail('invalid_input', 'Invalid subscription token.');
}

function createServices(
	db: DatabaseSync,
	settings: () => Settings | null,
	transport: Transport,
	krakenLiveHub: KrakenLiveHub,
	okxRegion: OkxRegion
) {
	function request(signal: AbortSignal): typeof fetch {
		return (input, init) =>
			(transport.fetch ?? fetch)(input, {
				...init,
				signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
			});
	}
	function otherProviders() {
		const controller = new AbortController();
		const config = settings();
		const providers = createOtherProviders({
			fetch: request(controller.signal),
			krakenLiveHub,
			alpacaWebSocketFactory: transport.alpacaWebSocketFactory,
			alpacaConfig: config
				? createAlpacaConfig({
						apiKeyId: config.keyId,
						apiSecretKey: config.secretKey,
						dataFeed: config.feed,
						paper: config.paper
					})
				: null
		});

		return {
			controller,
			providers,
			candles: createCandleService({
				db,
				registry: createProviderRegistry(providers),
				signal: controller.signal
			})
		};
	}
	function regionalProvider(region: OkxRegion) {
		const controller = new AbortController();
		const snapshots = createOkxSnapshots(db, region);
		const provider = createOkxProvider(request(controller.signal), Date.now, region, {
			onSnapshot: snapshots.save,
			webSocketFactory: transport.okxWebSocketFactory,
			url: transport.okxWebSocketUrl,
			wireSymbol: (id) =>
				db.prepare('SELECT wire_symbol FROM instruments WHERE id=? AND region=?').get(id, region)
					?.wire_symbol as string | undefined
		});
		return {
			controller,
			provider,
			region,
			candles: createCandleService({
				db,
				registry: createProviderRegistry([provider]),
				signal: controller.signal,
				okxRegion: region,
				snapshots
			})
		};
	}
	let other = otherProviders();
	let regional = regionalProvider(okxRegion);
	const requests = new Map<DataProvider, symbol>();
	function build(refreshOkx = false) {
		const [kraken, ...rest] = other.providers;
		const registry = createProviderRegistry([kraken, regional.provider, ...rest]);
		const { region, controller } = regional;
		const signal = other.controller.signal;
		return {
			registry,
			candles: regional.candles,
			otherCandles: other.candles,
			instruments: createInstrumentService({
				db,
				registry,
				requests,
				signalFor: (provider) => (provider === 'okx' ? controller.signal : signal),
				okxRegion: region,
				refreshOkx
			})
		};
	}
	const services = build();
	function stopOther() {
		other.controller.abort();
		services.registry.getProvider('alpaca')?.liveHub.dispose?.();
	}
	function stopRegional() {
		regional.controller.abort();
		regional.provider.liveHub.dispose?.();
	}
	return Object.assign(services, {
		changeOkxRegion(region: OkxRegion) {
			stopRegional();
			regional = regionalProvider(region);
			Object.assign(services, build(true));
		},
		reconfigure() {
			stopOther();
			other = otherProviders();
			Object.assign(services, build());
		},
		dispose() {
			stopOther();
			stopRegional();
		}
	});
}

export function createMarket(
	db: DatabaseSync,
	settings: () => Settings | null,
	send: (frame: LiveFrame) => void,
	transport: Transport = {},
	okxRegion: () => OkxRegion = () => 'global'
) {
	let services: ReturnType<typeof createServices> | undefined;
	const active = new Map<
		string,
		{ delivery: ReturnType<typeof createDelivery>; provider: DataProvider }
	>();
	let generation = 0;
	let kraken: KrakenLiveHub | undefined;
	function pruneInactive() {
		for (const [id, entry] of active) {
			if (!entry.delivery.isActive()) {
				active.delete(id);
			}
		}
	}
	function stopProvider(provider: DataProvider) {
		for (const [id, entry] of active) {
			if (entry.provider === provider) {
				entry.delivery.stop();
				active.delete(id);
			}
		}
	}
	function changeOkxRegion() {
		stopProvider('okx');
		services?.changeOkxRegion(okxRegion());
	}
	function reconfigure() {
		stopProvider('alpaca');
		services?.reconfigure();
	}
	function reset() {
		for (const entry of active.values()) {
			entry.delivery.stop();
		}
		active.clear();
		generation = 0;
		services?.dispose();
		services = undefined;
		kraken?.dispose?.();
		kraken = undefined;
	}
	function getServices() {
		kraken ??= createKrakenLiveHub({ webSocketFactory: transport.krakenWebSocketFactory });
		return (services ??= createServices(db, settings, transport, kraken, okxRegion()));
	}
	function selection(args: DesktopCommands['load_candles']['args']) {
		const parsed = parseInstrumentId(args.instrument);
		if (
			!parsed ||
			!isTimeframe(args.timeframe) ||
			(parsed.exchange === 'KRAKEN' && !parsed.symbol.includes('/'))
		)
			fail('invalid_input', 'Invalid instrument or timeframe.');
		return parsed;
	}
	function current(token: LiveToken) {
		readToken(token);
		const entry = active.get(token.id);
		if (!entry || entry.delivery.subscription.generation !== token.generation) return undefined;
		return entry.delivery;
	}
	const handlers = {
		async list_instruments(args) {
			const data = await getServices().instruments.getInstruments(args.provider);
			return args.query?.trim()
				? {
						...data,
						instruments: filterAndRankInstruments(data.instruments, args.query)
					}
				: data;
		},
		async load_candles(args, signal?: AbortSignal): Promise<CandlesResponse> {
			const parsed = selection(args);
			const service = getServices();
			if (!service.registry.resolveInstrument(parsed.id)) {
				const candles = db
					.prepare(
						'SELECT open_time,open,high,low,close,volume FROM candles WHERE instrument=? AND timeframe=? AND is_closed=1 ORDER BY open_time'
					)
					.all(parsed.id, args.timeframe);
				if (candles.length)
					return {
						instrument: parsed.id,
						timeframe: args.timeframe,
						candles: candles.map((row) => ({
							openTime: Number(row.open_time),
							open: Number(row.open),
							high: Number(row.high),
							low: Number(row.low),
							close: Number(row.close),
							volume: Number(row.volume),
							isClosed: true
						})),
						stale: true,
						error: isAlpacaStock(parsed.id)
							? 'Configure Alpaca to continue.'
							: 'No provider available for this instrument.'
					};
				fail('provider_unavailable', 'No provider available for this instrument.');
			}
			return (parsed.exchange === 'OKX' ? service.candles : service.otherCandles).getCandles({
				...args,
				signal
			});
		},
		subscribe_live(args) {
			const parsed = selection(args);
			const provider = getServices().registry.resolveInstrument(parsed.id);
			if (!provider) fail('provider_unavailable', 'No provider available for this instrument.');
			const subscription = readToken(args.subscription);
			if (subscription.generation <= generation)
				fail('subscription_superseded', 'Subscription has been superseded.');
			pruneInactive();
			if (!active.has(subscription.id) && active.size >= MAX_EXPRESSION_INSTRUMENTS)
				fail(
					'invalid_input',
					`Active live subscription limit (${MAX_EXPRESSION_INSTRUMENTS}) exceeded.`
				);
			generation = subscription.generation;
			active.get(subscription.id)?.delivery.stop();
			const delivery = createDelivery(subscription, send);
			active.set(subscription.id, { delivery, provider: provider.provider });
			delivery.start(provider.liveHub, parsed.id, args.timeframe);
			return { subscription };
		},
		ack_live(args) {
			const delivery = current(args.subscription);
			return delivery ? delivery.ack(args.sequence) : { state: 'expired' as const };
		},
		unsubscribe_live(args) {
			const delivery = current(args.subscription);
			if (delivery) {
				delivery.stop();
				active.delete(args.subscription.id);
			}
			return null;
		}
	} satisfies Pick<
		DesktopHandlers,
		'list_instruments' | 'load_candles' | 'subscribe_live' | 'ack_live' | 'unsubscribe_live'
	>;
	async function attempt<T>(run: () => T | Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			if (isIpcError(error)) throw error;
			// Let the backend normalize local storage failures; keep provider failures separate.
			if (
				error instanceof Error &&
				'code' in error &&
				typeof error.code === 'string' &&
				(error.code.startsWith('ERR_SQLITE') || error.code === 'ERR_INVALID_STATE')
			)
				throw error;
			if (error instanceof AlpacaApiError) {
				if (error.status === 401)
					fail('provider_authentication_failed', 'Alpaca authentication failed.');
				if (error.status === 403) fail('provider_feed_access_denied', 'Alpaca feed access denied.');
			}
			fail('provider_failure', 'Could not load market data.');
		}
	}
	return {
		changeOkxRegion,
		reconfigure,
		reset,
		dispose: reset,
		older: (args: DesktopCommands['backfill_history']['args'], signal: AbortSignal) =>
			attempt(() => {
				selection(args);
				return getServices().candles.older(args, signal);
			}),
		listInstruments: (args: DesktopCommands['list_instruments']['args']) =>
			attempt(() => handlers.list_instruments(args)),
		loadCandles: (args: DesktopCommands['load_candles']['args'], signal?: AbortSignal) =>
			attempt(() => handlers.load_candles(args, signal)),
		subscribeLive: (args: DesktopCommands['subscribe_live']['args']) =>
			attempt(() => handlers.subscribe_live(args)),
		ackLive: (args: DesktopCommands['ack_live']['args']) => attempt(() => handlers.ack_live(args)),
		unsubscribeLive: (args: DesktopCommands['unsubscribe_live']['args']) =>
			attempt(() => handlers.unsubscribe_live(args))
	};
}
