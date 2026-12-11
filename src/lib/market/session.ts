import {
	getKrakenWsInterval,
	mergeLiveCandleUpdate,
	type LiveOhlcUpdate,
	type MonthlyRollupTracker
} from '#lib/live/formingCandle.ts';
import type {
	Candle,
	CandlesResponse,
	ConnectionStatus,
	Pair,
	PairsResponse,
	Timeframe
} from '#lib/types/market.ts';
import type { KrakenLiveClient, KrakenLiveClientOptions } from '#lib/live/krakenWs.ts';

export interface MarketSelection {
	pair: string;
	timeframe: Timeframe;
	priceDecimals?: number;
}

export interface MarketDataSeed extends MarketSelection {
	candles: Candle[];
	stale: boolean;
	error: string | null;
	pairs: Pair[];
	pairsStale: boolean;
}

export interface MarketDataSnapshot {
	selectedPair: string;
	selectedTimeframe: Timeframe;
	loadedPair: string;
	loadedTimeframe: Timeframe;
	candles: Candle[];
	priceDecimals: number | undefined;
	stale: boolean;
	error: string | null;
	pairs: Pair[];
	pairsStale: boolean;
	pairsError: string | null;
	loadingPairs: boolean;
	loadingPair: boolean;
	loadingTimeframe: Timeframe | null;
	connectionStatus: ConnectionStatus;
	status: ConnectionStatus;
}

type HttpResponse = Pick<Response, 'ok' | 'json'>;
export interface MarketDataHttp {
	candles(selection: MarketSelection, signal: AbortSignal): Promise<HttpResponse>;
	pairs(signal: AbortSignal): Promise<HttpResponse>;
}
export interface MarketDataAdapters {
	http: MarketDataHttp;
	createLiveClient(
		options: Pick<KrakenLiveClientOptions, 'onUpdate' | 'onStatusChange'>
	): KrakenLiveClient;
}

/** One page's market state. Construction and subscription never start I/O. */
export function createMarketDataSession(initial: MarketDataSeed, adapters: MarketDataAdapters) {
	let state: MarketDataSnapshot = {
		selectedPair: initial.pair,
		loadedPair: initial.pair,
		selectedTimeframe: initial.timeframe,
		loadedTimeframe: initial.timeframe,
		candles: initial.candles,
		priceDecimals: initial.priceDecimals,
		stale: initial.stale,
		error: initial.error,
		pairs: initial.pairs,
		pairsStale: initial.pairsStale,
		pairsError: null,
		loadingPairs: false,
		loadingPair: false,
		loadingTimeframe: null,
		connectionStatus: 'reconnecting',
		status: initial.stale ? 'stale' : 'reconnecting'
	};
	let monthlyTracker: MonthlyRollupTracker | null = null;
	let catalogRequest: AbortController | null = null;
	let candleRequest: AbortController | null = null;
	let disposed = false;
	let liveClient: KrakenLiveClient | null = null;
	const listeners = new Set<(value: MarketDataSnapshot) => void>();
	function wirePair(snapshot = state) {
		return (
			snapshot.pairs.find((pair) => pair.displayName === snapshot.loadedPair)?.wsSymbol ??
			snapshot.loadedPair
		);
	}
	function publish(patch: Partial<MarketDataSnapshot>) {
		if (disposed) return;
		const previous = state;
		state = { ...state, ...patch };
		state.status = state.stale ? 'stale' : state.connectionStatus;
		if (
			previous.loadedPair !== state.loadedPair ||
			previous.loadedTimeframe !== state.loadedTimeframe ||
			wirePair(previous) !== wirePair()
		) {
			monthlyTracker = null;
			liveClient?.subscribe(wirePair(), state.loadedTimeframe);
		}
		for (const listener of listeners) listener(state);
	}
	function handleLiveUpdates(updates: LiveOhlcUpdate[]) {
		if (disposed) return;
		let candles = state.candles;
		for (const update of updates) {
			if (
				update.pair !== wirePair() ||
				update.intervalMinutes !== getKrakenWsInterval(state.loadedTimeframe)
			)
				continue;
			const merged = mergeLiveCandleUpdate(candles, state.loadedTimeframe, update, monthlyTracker);
			if (merged.changed) {
				candles = merged.candles;
				monthlyTracker = merged.monthlyTracker;
			}
		}
		if (candles !== state.candles) publish({ candles });
	}
	function precision(selection: MarketSelection, pair = selection.pair) {
		return (
			selection.priceDecimals ??
			state.pairs.find((item) => item.displayName === pair)?.priceDecimals ??
			(pair === state.loadedPair ? state.priceDecimals : undefined)
		);
	}
	return {
		start() {
			if (disposed || liveClient) return;
			liveClient = adapters.createLiveClient({
				onUpdate: handleLiveUpdates,
				onStatusChange: (connectionStatus) => publish({ connectionStatus })
			});
			liveClient.connect(wirePair(), state.loadedTimeframe);
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			candleRequest?.abort();
			catalogRequest?.abort();
			liveClient?.disconnect();
		},
		async select(selection: MarketSelection) {
			if (disposed) return;
			const { pair, timeframe } = selection;
			const sameSelection = pair === state.selectedPair && timeframe === state.selectedTimeframe;
			if (sameSelection && candleRequest) return;
			if (
				sameSelection &&
				!state.error &&
				pair === state.loadedPair &&
				timeframe === state.loadedTimeframe
			)
				return;
			const previous = candleRequest;
			const controller = new AbortController();
			candleRequest = controller;
			previous?.abort();
			const ownsRequest = () => !disposed && candleRequest === controller;
			publish({
				selectedPair: pair,
				selectedTimeframe: timeframe,
				loadingPair: pair !== state.loadedPair,
				loadingTimeframe: pair === state.loadedPair ? timeframe : null,
				error: pair === state.loadedPair ? state.error : null
			});
			try {
				const response = await adapters.http.candles(selection, controller.signal);
				if (!ownsRequest()) return;
				const payload = (await response.json()) as Partial<CandlesResponse>;
				if (!ownsRequest()) return;
				if (!response.ok || !Array.isArray(payload.candles)) {
					throw new Error(payload.error ?? `Unable to load ${pair} (${timeframe})`);
				}
				monthlyTracker = null;
				publish({
					loadedPair: payload.pair ?? pair,
					loadedTimeframe: payload.timeframe ?? timeframe,
					candles: payload.candles,
					stale: Boolean(payload.stale),
					error: payload.error ?? null,
					priceDecimals: precision(selection, payload.pair ?? pair)
				});
			} catch (error) {
				if (!ownsRequest()) return;
				const message =
					error instanceof Error ? error.message : 'Unable to load market data from Kraken';
				const retained = pair === state.loadedPair;
				publish({
					error: message,
					stale: true,
					...(retained
						? {}
						: {
								loadedPair: pair,
								loadedTimeframe: timeframe,
								candles: [],
								priceDecimals: precision(selection)
							})
				});
			} finally {
				if (ownsRequest()) {
					candleRequest = null;
					publish({ loadingPair: false, loadingTimeframe: null });
				}
			}
		},
		async ensurePairsLoaded() {
			if (disposed || catalogRequest || state.pairs.length > 0) return;
			const controller = new AbortController();
			catalogRequest = controller;
			const ownsRequest = () => !disposed && catalogRequest === controller;
			publish({ loadingPairs: true, pairsError: null });
			try {
				const response = await adapters.http.pairs(controller.signal);
				if (!ownsRequest()) return;
				if (!response.ok) throw new Error('Unable to load Pairs from Kraken');
				const payload = (await response.json()) as PairsResponse;
				if (!ownsRequest()) return;
				if (!Array.isArray(payload.pairs)) throw new Error('Unable to load Pairs from Kraken');
				const match = payload.pairs.find((pair) => pair.displayName === state.loadedPair);
				publish({
					pairs: payload.pairs,
					pairsStale: payload.stale,
					priceDecimals: state.priceDecimals ?? match?.priceDecimals
				});
			} catch (error) {
				if (!ownsRequest()) return;
				publish({
					pairsStale: true,
					pairsError: error instanceof Error ? error.message : 'Unable to load Pairs from Kraken'
				});
			} finally {
				if (ownsRequest()) {
					catalogRequest = null;
					publish({ loadingPairs: false });
				}
			}
		},
		subscribe(listener: (value: MarketDataSnapshot) => void) {
			listeners.add(listener);
			listener(state);
			return () => {
				listeners.delete(listener);
			};
		}
	};
}
