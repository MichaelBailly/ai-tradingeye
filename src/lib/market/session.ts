import {
	mergeLiveCandleUpdate,
	type LiveOhlcUpdate,
	type MonthlyRollupTracker
} from '#lib/live/formingCandle.ts';
import type {
	Candle,
	CandlesResponse,
	ConnectionStatus,
	Instrument,
	InstrumentsResponse,
	ProviderCatalogMetadata,
	Timeframe
} from '#lib/types/market.ts';
import type { LiveClient, LiveClientCallbacks } from '#lib/live/client.ts';

export interface MarketSelection {
	instrument: string;
	timeframe: Timeframe;
	priceDecimals?: number;
	volumeDecimals?: number;
}

export interface MarketDataSeed extends MarketSelection {
	candles: Candle[];
	stale: boolean;
	error: string | null;
	instruments: Instrument[];
	instrumentsStale: boolean;
	providers?: ProviderCatalogMetadata;
}

export interface MarketDataSnapshot {
	selectedInstrument: string;
	selectedTimeframe: Timeframe;
	loadedInstrument: string;
	loadedTimeframe: Timeframe;
	candles: Candle[];
	priceDecimals: number | undefined;
	volumeDecimals: number | undefined;
	stale: boolean;
	error: string | null;
	instruments: Instrument[];
	instrumentsStale: boolean;
	providers: ProviderCatalogMetadata;
	instrumentsError: string | null;
	loadingInstruments: boolean;
	loadingInstrument: boolean;
	loadingTimeframe: Timeframe | null;
	connectionStatus: ConnectionStatus;
	status: ConnectionStatus;
}

type HttpResponse = Pick<Response, 'ok' | 'json'>;
export interface MarketDataHttp {
	candles(selection: MarketSelection, signal: AbortSignal): Promise<HttpResponse>;
	instruments(signal: AbortSignal): Promise<HttpResponse>;
}
export interface MarketDataAdapters {
	http: MarketDataHttp;
	createLiveClient(options: Pick<LiveClientCallbacks, 'onUpdate' | 'onStatusChange'>): LiveClient;
}

/** One page's market state. Construction and subscription never start I/O. */
export function createMarketDataSession(initial: MarketDataSeed, adapters: MarketDataAdapters) {
	let state: MarketDataSnapshot = {
		selectedInstrument: initial.instrument,
		loadedInstrument: initial.instrument,
		selectedTimeframe: initial.timeframe,
		loadedTimeframe: initial.timeframe,
		candles: initial.candles,
		priceDecimals: initial.priceDecimals,
		volumeDecimals: initial.volumeDecimals,
		stale: initial.stale,
		error: initial.error,
		instruments: initial.instruments,
		instrumentsStale: initial.instrumentsStale,
		providers: initial.providers ?? {},
		instrumentsError: null,
		loadingInstruments: false,
		loadingInstrument: false,
		loadingTimeframe: null,
		connectionStatus: 'reconnecting',
		status: initial.stale ? 'stale' : 'reconnecting'
	};
	let monthlyTracker: MonthlyRollupTracker | null = null;
	let catalogRequest: AbortController | null = null;
	let candleRequest: AbortController | null = null;
	let disposed = false;
	let liveClient: LiveClient | null = null;
	const listeners = new Set<(value: MarketDataSnapshot) => void>();
	function publish(patch: Partial<MarketDataSnapshot>) {
		if (disposed) return;
		const previous = state;
		state = { ...state, ...patch };
		state.status = state.stale ? 'stale' : state.connectionStatus;
		if (
			previous.loadedInstrument !== state.loadedInstrument ||
			previous.loadedTimeframe !== state.loadedTimeframe
		) {
			monthlyTracker = null;
			liveClient?.subscribe(state.loadedInstrument, state.loadedTimeframe);
		}
		for (const listener of listeners) listener(state);
	}
	function handleLiveUpdates(updates: LiveOhlcUpdate[]) {
		if (disposed) return;
		let candles = state.candles;
		for (const update of updates) {
			if (
				update.instrument !== state.loadedInstrument ||
				update.timeframe !== state.loadedTimeframe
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
	function precision(selection: MarketSelection, instrument = selection.instrument) {
		return (
			selection.priceDecimals ??
			state.instruments.find((item) => item.id === instrument)?.priceDecimals ??
			(instrument === state.loadedInstrument ? state.priceDecimals : undefined)
		);
	}
	function volumePrecision(selection: MarketSelection, instrument = selection.instrument) {
		return (
			selection.volumeDecimals ??
			state.instruments.find((item) => item.id === instrument)?.volumeDecimals ??
			(instrument === state.loadedInstrument ? state.volumeDecimals : undefined)
		);
	}
	return {
		start() {
			if (disposed || liveClient) return;
			liveClient = adapters.createLiveClient({
				onUpdate: handleLiveUpdates,
				onStatusChange: (connectionStatus) => publish({ connectionStatus })
			});
			liveClient.connect(state.loadedInstrument, state.loadedTimeframe);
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
			const { instrument, timeframe } = selection;
			const sameSelection =
				instrument === state.selectedInstrument && timeframe === state.selectedTimeframe;
			if (sameSelection && candleRequest) return;
			if (
				sameSelection &&
				!state.error &&
				instrument === state.loadedInstrument &&
				timeframe === state.loadedTimeframe
			)
				return;
			const previous = candleRequest;
			const controller = new AbortController();
			candleRequest = controller;
			previous?.abort();
			const ownsRequest = () => !disposed && candleRequest === controller;
			publish({
				selectedInstrument: instrument,
				selectedTimeframe: timeframe,
				loadingInstrument: instrument !== state.loadedInstrument,
				loadingTimeframe: instrument === state.loadedInstrument ? timeframe : null,
				error: instrument === state.loadedInstrument ? state.error : null
			});
			try {
				const response = await adapters.http.candles(selection, controller.signal);
				if (!ownsRequest()) return;
				const payload = (await response.json()) as Partial<CandlesResponse>;
				if (!ownsRequest()) return;
				if (!response.ok || !Array.isArray(payload.candles)) {
					throw new Error(payload.error ?? `Unable to load ${instrument} (${timeframe})`);
				}
				monthlyTracker = null;
				publish({
					loadedInstrument: payload.instrument ?? instrument,
					loadedTimeframe: payload.timeframe ?? timeframe,
					candles: payload.candles,
					stale: Boolean(payload.stale),
					error: payload.error ?? null,
					priceDecimals: precision(selection, payload.instrument ?? instrument),
					volumeDecimals: volumePrecision(selection, payload.instrument ?? instrument)
				});
			} catch (error) {
				if (!ownsRequest()) return;
				const message = error instanceof Error ? error.message : 'Unable to load market data';
				const retained = instrument === state.loadedInstrument;
				publish({
					error: message,
					stale: true,
					...(retained
						? {}
						: {
								loadedInstrument: instrument,
								loadedTimeframe: timeframe,
								candles: [],
								priceDecimals: precision(selection),
								volumeDecimals: volumePrecision(selection)
							})
				});
			} finally {
				if (ownsRequest()) {
					candleRequest = null;
					publish({ loadingInstrument: false, loadingTimeframe: null });
				}
			}
		},
		async ensureInstrumentsLoaded() {
			if (disposed || catalogRequest || state.instruments.length > 0) return;
			const controller = new AbortController();
			catalogRequest = controller;
			const ownsRequest = () => !disposed && catalogRequest === controller;
			publish({ loadingInstruments: true, instrumentsError: null });
			try {
				const response = await adapters.http.instruments(controller.signal);
				if (!ownsRequest()) return;
				if (!response.ok) throw new Error('Unable to load Instruments');
				const payload = (await response.json()) as InstrumentsResponse;
				if (!ownsRequest()) return;
				if (!Array.isArray(payload.instruments)) throw new Error('Unable to load Instruments');
				const match = payload.instruments.find((item) => item.id === state.loadedInstrument);
				publish({
					instruments: payload.instruments,
					instrumentsStale: payload.stale,
					providers: payload.providers ?? state.providers,
					priceDecimals: state.priceDecimals ?? match?.priceDecimals,
					volumeDecimals: state.volumeDecimals ?? match?.volumeDecimals
				});
			} catch (error) {
				if (!ownsRequest()) return;
				publish({
					instrumentsStale: true,
					instrumentsError: error instanceof Error ? error.message : 'Unable to load Instruments'
				});
			} finally {
				if (ownsRequest()) {
					catalogRequest = null;
					publish({ loadingInstruments: false });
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
