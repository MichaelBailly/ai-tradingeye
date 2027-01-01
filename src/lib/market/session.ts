import {
	evaluateExpressionCandle,
	parseResolvedExpression,
	type ResolvedExpression
} from '#lib/expressions/index.ts';
import { advancesSnapshot } from '#lib/live/snapshot.ts';
import { DATA_PROVIDERS, providerOwnsInstrument, type DataProvider } from '#lib/types/market.ts';
import { rankInstruments } from '#lib/instruments/ranking.ts';
import { createFormingCandleMerge, type LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type {
	Candle,
	CandlesResponse,
	ConnectionStatus,
	Instrument,
	InstrumentsResponse,
	ProviderCatalogMetadata,
	Timeframe
} from '#lib/types/market.ts';
import type { LiveClient, LiveClientCallbacks, LiveRecoveryReason } from '#lib/live/client.ts';

export interface MarketSelection {
	cachedOnly?: boolean;
	instrument: string;
	timeframe: Timeframe;
	priceDecimals?: number;
	volumeDecimals?: number;
}

export interface MarketDataSeed extends MarketSelection {
	candles: Candle[];
	stale: boolean;
	error: string | null;
	errorCode?: string | null;
	instruments: Instrument[];
	instrumentsStale: boolean;
	providers?: ProviderCatalogMetadata;
}

export interface MarketDataSnapshot {
	unavailable: boolean;
	selectedInstrument: string;
	selectedTimeframe: Timeframe;
	loadedInstrument: string;
	loadedTimeframe: Timeframe;
	candles: Candle[];
	priceDecimals: number | undefined;
	volumeDecimals: number | undefined;
	stale: boolean;
	error: string | null;
	errorCode?: string | null;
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

export interface MarketDataTransport {
	backfillHistory?(selection: MarketSelection, signal: AbortSignal): Promise<CandlesResponse>;
	loadCandles(selection: MarketSelection, signal: AbortSignal): Promise<CandlesResponse>;
	listInstruments(signal: AbortSignal, provider: DataProvider): Promise<InstrumentsResponse>;
}
export interface MarketDataAdapters {
	transport: MarketDataTransport;
	createLiveClient(options: LiveClientCallbacks): LiveClient;
	initialRecoveryBackoffMs?: number;
	maxRecoveryBackoffMs?: number;
}

// OKX caches can lag the socket. Spot volume is cumulative within a bucket.
function repairOkxHistory(current: Candle[], received: Candle[]) {
	const merged = new Map(current.map((c) => [c.openTime, c]));
	for (const candle of received) {
		const prior = merged.get(candle.openTime);
		if (!prior || advancesSnapshot(candle, prior)) merged.set(candle.openTime, candle);
	}
	return [...merged.values()].sort((a, b) => a.openTime - b.openTime);
}

function requireMatchingCandles(
	payload: CandlesResponse,
	{ instrument, timeframe }: MarketSelection
) {
	if (
		!payload ||
		!Array.isArray(payload.candles) ||
		payload.instrument !== instrument ||
		payload.timeframe !== timeframe
	) {
		throw new Error(payload?.error ?? `Unable to load ${instrument} (${timeframe})`);
	}
}

function resolveSingleExpression(instrument: string): ResolvedExpression | null {
	const parsed = parseResolvedExpression(instrument);
	return parsed && parsed.instruments.length === 1 ? parsed : null;
}

function sourceInstrumentFor(instrument: string): string {
	return resolveSingleExpression(instrument)?.instruments[0] ?? instrument;
}

function evaluateSingleExpressionCandles(
	sourceCandles: Candle[],
	expression: ResolvedExpression | null
): Candle[] {
	if (!expression) return sourceCandles;
	const constituentId = expression.instruments[0];
	const evaluated: Candle[] = [];
	for (const candle of sourceCandles) {
		const next = evaluateExpressionCandle(expression.ast, { [constituentId]: candle });
		if (next) evaluated.push(next);
	}
	return evaluated;
}

/** One page's market state. Construction and subscription never start I/O. */
export function createMarketDataSession(initial: MarketDataSeed, adapters: MarketDataAdapters) {
	let loadedExpression: ResolvedExpression | null = resolveSingleExpression(initial.instrument);
	let rawSourceCandles: Candle[] = initial.candles;
	let state: MarketDataSnapshot = {
		unavailable: false,
		selectedInstrument: initial.instrument,
		loadedInstrument: initial.instrument,
		selectedTimeframe: initial.timeframe,
		loadedTimeframe: initial.timeframe,
		candles: evaluateSingleExpressionCandles(rawSourceCandles, loadedExpression),
		priceDecimals: loadedExpression ? undefined : initial.priceDecimals,
		volumeDecimals: loadedExpression ? undefined : initial.volumeDecimals,
		stale: initial.stale,
		error: initial.error,
		errorCode: null,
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
	let formingCandleMerge = createFormingCandleMerge({
		instrument: sourceInstrumentFor(initial.instrument),
		timeframe: initial.timeframe,
		candles: rawSourceCandles
	});
	let regionGeneration = 0;
	const catalogRequests = new Map<DataProvider, AbortController>();
	const catalogNames = { kraken: 'Kraken', alpaca: 'Alpaca', okx: 'OKX' };
	async function loadCatalog(provider: DataProvider, force: boolean) {
		const previous = catalogRequests.get(provider);
		if (!force && (previous || (state.providers[provider] && !state.providers[provider]?.stale)))
			return;
		previous?.abort();
		const request = new AbortController();
		catalogRequests.set(provider, request);
		publish({ loadingInstruments: true });
		let payload: InstrumentsResponse | undefined;
		try {
			payload = await adapters.transport.listInstruments(request.signal, provider);
			if (!Array.isArray(payload?.instruments)) payload = undefined;
		} catch {
			// Keep the last published results on transport failure.
		}
		if (disposed || request.signal.aborted) return;
		catalogRequests.delete(provider);
		const results =
			payload?.instruments.filter((item) => item.provider === provider) ??
			state.instruments.filter((item) => item.provider === provider);
		const instruments = rankInstruments([
			...state.instruments.filter((item) => item.provider !== provider),
			...results
		]);
		const providers = {
			...state.providers,
			[provider]: {
				...payload?.providers?.[provider],
				available: payload?.providers?.[provider]?.available ?? true,
				stale: payload?.stale ?? true
			}
		};
		const failures = DATA_PROVIDERS.filter((name) => providers[name]?.stale).map(
			(name) =>
				catalogNames[name] +
				(instruments.some((i) => i.provider === name)
					? ' catalog stale (cached results)'
					: ' catalog unavailable')
		);
		const selected = state.selectedInstrument;
		const selectedSource = sourceInstrumentFor(selected);
		const selectedPair = providerOwnsInstrument(provider, selectedSource) && provider !== 'alpaca';
		const confirmed = selectedPair && payload && !payload.stale && providers[provider]?.available;
		const unavailable = confirmed
			? !results.some((item) => item.id === selectedSource)
			: state.unavailable;
		if (unavailable && !state.unavailable) {
			cancelRecovery();
			cancelArchive();
			livePaused = true;
			liveClient?.disconnect();
		}
		const match = loadedExpression
			? undefined
			: results.find((item) => item.id === state.loadedInstrument);
		publish({
			unavailable,
			instruments,
			providers,
			instrumentsError: failures.join(' · ') || null,
			instrumentsStale: failures.length > 0,
			loadingInstruments: catalogRequests.size > 0,
			priceDecimals: state.priceDecimals ?? match?.priceDecimals,
			volumeDecimals: state.volumeDecimals ?? match?.volumeDecimals
		});
	}

	let candleRequest: AbortController | null = null;
	let archiveRequest: AbortController | null = null;
	let archiveTimer: ReturnType<typeof setTimeout> | null = null;
	function cancelArchive() {
		if (archiveTimer !== null) clearTimeout(archiveTimer);
		archiveTimer = null;
		archiveRequest?.abort();
		archiveRequest = null;
	}
	function startArchive() {
		cancelArchive();
		const loadedSelection = state.loadedInstrument;
		const loadedSource = sourceInstrumentFor(loadedSelection);
		if (
			!adapters.transport.backfillHistory ||
			disposed ||
			!liveClient ||
			state.unavailable ||
			state.error ||
			!rawSourceCandles.length ||
			!(
				loadedSource.startsWith('OKX:') ||
				(loadedSource.startsWith('KRAKEN:') &&
					['1D', '1W', '1M'].includes(state.loadedTimeframe))
			)
		)
			return;
		const sourceSelection = {
			instrument: loadedSource,
			timeframe: state.loadedTimeframe
		};
		const controller = new AbortController();
		archiveRequest = controller;
		if (loadedSource.startsWith('OKX:')) {
			const backfill = adapters.transport.backfillHistory.bind(adapters.transport);
			async function download() {
				while (!controller.signal.aborted) {
					const page = await backfill(sourceSelection, controller.signal);
					if (
						controller.signal.aborted ||
						page.instrument !== loadedSource ||
						page.timeframe !== sourceSelection.timeframe ||
						state.loadedInstrument !== loadedSelection ||
						!page.candles.length
					)
						return;
					const first = rawSourceCandles[0].openTime;
					const older = page.candles.filter((c) => c.openTime < first);
					if (!older.length) return;
					const merged = older.concat(rawSourceCandles);
					publishHistory(
						{
							loadedInstrument: loadedSelection,
							loadedTimeframe: sourceSelection.timeframe,
							candles: merged
						},
						merged
					);
				}
			}
			void download().catch(() => {
				if (!controller.signal.aborted) archiveTimer = setTimeout(startArchive, 300_000);
			});
			return;
		}
		const baseline = new Map(rawSourceCandles.map((c) => [c.openTime, c]));
		void adapters.transport
			.backfillHistory(sourceSelection, controller.signal)
			.then((payload) => {
				if (
					disposed ||
					archiveRequest !== controller ||
					controller.signal.aborted ||
					payload.instrument !== loadedSource ||
					payload.timeframe !== state.loadedTimeframe ||
					state.loadedInstrument !== loadedSelection
				)
					return;
				const merged = new Map(payload.candles.map((candle) => [candle.openTime, candle]));
				for (const candle of rawSourceCandles) {
					if (!candle.isClosed || candle !== baseline.get(candle.openTime))
						merged.set(candle.openTime, candle);
				}
				const sorted = [...merged.values()].sort((a, b) => a.openTime - b.openTime);
				publishHistory(
					{
						loadedInstrument: loadedSelection,
						loadedTimeframe: state.loadedTimeframe,
						candles: sorted
					},
					sorted
				);
				if (archiveRequest === controller)
					archiveTimer = setTimeout(startArchive, payload.stale ? 300_000 : 86_400_000);
			})
			.catch(() => {
				if (archiveRequest === controller && !disposed)
					archiveTimer = setTimeout(startArchive, 300_000);
			});
	}
	let disposed = false;
	let liveClient: LiveClient | null = null;
	let livePaused = false;
	let recoveryInFlight: Promise<void> | null = null;
	let recoveryRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let recoveryAttempts = 0;
	let recoveryGeneration = 0;
	const initialRecoveryBackoffMs = adapters.initialRecoveryBackoffMs ?? 1_000;
	const maxRecoveryBackoffMs = adapters.maxRecoveryBackoffMs ?? 30_000;
	const listeners = new Set<(value: MarketDataSnapshot) => void>();
	function cancelRecovery() {
		recoveryGeneration += 1;
		recoveryInFlight = null;
		recoveryAttempts = 0;
		if (recoveryRetryTimer !== null) {
			clearTimeout(recoveryRetryTimer);
			recoveryRetryTimer = null;
		}
	}
	function publish(patch: Partial<MarketDataSnapshot>) {
		if (disposed) return;
		const previous = state;
		state = { ...state, ...patch };
		state.status = state.stale || state.unavailable ? 'stale' : state.connectionStatus;
		if (
			!livePaused &&
			(previous.loadedInstrument !== state.loadedInstrument ||
				previous.loadedTimeframe !== state.loadedTimeframe)
		) {
			liveClient?.subscribe(sourceInstrumentFor(state.loadedInstrument), state.loadedTimeframe);
		}
		for (const listener of listeners) listener(state);
	}
	function publishHistory(
		patch: Pick<MarketDataSnapshot, 'loadedInstrument' | 'loadedTimeframe' | 'candles'> &
			Partial<MarketDataSnapshot>,
		sourceCandles?: Candle[]
	) {
		loadedExpression = resolveSingleExpression(patch.loadedInstrument);
		const underlying = loadedExpression?.instruments[0] ?? patch.loadedInstrument;
		rawSourceCandles = sourceCandles ?? patch.candles;
		formingCandleMerge = createFormingCandleMerge({
			instrument: underlying,
			timeframe: patch.loadedTimeframe,
			candles: rawSourceCandles
		});
		const evaluated = evaluateSingleExpressionCandles(rawSourceCandles, loadedExpression);
		publish({ ...patch, candles: evaluated });
	}
	function handleLiveUpdates(updates: LiveOhlcUpdate[]) {
		if (disposed || livePaused) return;
		const nextRaw = formingCandleMerge.apply(updates);
		if (nextRaw !== rawSourceCandles) {
			rawSourceCandles = nextRaw;
			publish({ candles: evaluateSingleExpressionCandles(rawSourceCandles, loadedExpression) });
		}
	}
	function scheduleRecoveryRetry(reason: LiveRecoveryReason, expectedGeneration: number) {
		if (disposed || recoveryGeneration !== expectedGeneration) return;
		if (recoveryRetryTimer !== null) {
			clearTimeout(recoveryRetryTimer);
			recoveryRetryTimer = null;
		}
		recoveryAttempts += 1;
		const delay = Math.min(
			maxRecoveryBackoffMs,
			initialRecoveryBackoffMs * 2 ** (recoveryAttempts - 1)
		);
		recoveryRetryTimer = setTimeout(() => {
			recoveryRetryTimer = null;
			if (disposed || recoveryGeneration !== expectedGeneration) return;
			void runRecovery(reason, expectedGeneration);
		}, delay);
	}
	function runRecovery(reason: LiveRecoveryReason, expectedGeneration?: number): Promise<void> {
		if (disposed || state.unavailable) return Promise.resolve();
		if (
			candleRequest !== null &&
			(state.selectedInstrument !== state.loadedInstrument ||
				state.selectedTimeframe !== state.loadedTimeframe)
		) {
			livePaused = true;
			liveClient?.disconnect();
			return Promise.resolve();
		}
		if (recoveryInFlight !== null) {
			return recoveryInFlight;
		}
		if (recoveryRetryTimer !== null) {
			clearTimeout(recoveryRetryTimer);
			recoveryRetryTimer = null;
		}
		cancelArchive();
		const myGeneration = expectedGeneration ?? ++recoveryGeneration;
		if (expectedGeneration === undefined) {
			recoveryAttempts = 0;
		}

		livePaused = true;
		liveClient?.disconnect();

		const isSoftTrigger =
			reason === 'upstream_reconnect' || reason === 'resume' || reason === 'network_restore';
		if (isSoftTrigger) {
			if (state.connectionStatus !== 'stale') {
				publish({ connectionStatus: 'reconnecting' });
			}
		} else {
			publish({ connectionStatus: 'stale' });
		}

		const targetSelection = state.loadedInstrument;
		const targetExpr = resolveSingleExpression(targetSelection);
		const targetSource = targetExpr?.instruments[0] ?? targetSelection;
		const selection: MarketSelection = {
			instrument: targetSource,
			timeframe: state.loadedTimeframe,
			priceDecimals: targetExpr ? undefined : state.priceDecimals,
			volumeDecimals: targetExpr ? undefined : state.volumeDecimals
		};
		const previous = candleRequest;
		const controller = new AbortController();
		candleRequest = controller;
		previous?.abort();
		const ownsRecovery = () =>
			!disposed && recoveryGeneration === myGeneration && candleRequest === controller;

		let task: Promise<void> | null = null;
		task = (async () => {
			try {
				const payload = await adapters.transport.loadCandles(selection, controller.signal);
				if (!ownsRecovery()) return;
				requireMatchingCandles(payload, selection);
				const { instrument: nextSource, timeframe: nextTimeframe } = payload;
				const nextCandles =
					nextSource.startsWith('OKX:') &&
					targetSelection === state.loadedInstrument &&
					nextTimeframe === state.loadedTimeframe
						? repairOkxHistory(rawSourceCandles, payload.candles)
						: payload.candles;
				if (payload.stale) {
					publishHistory(
						{
							loadedInstrument: targetSelection,
							loadedTimeframe: nextTimeframe,
							candles: nextCandles,
							stale: true,
							error: payload.error ?? null,
							errorCode: null,
							connectionStatus: 'stale',
							priceDecimals: targetExpr
								? undefined
								: (payload.priceDecimals ?? precision(selection, nextSource)),
							volumeDecimals: targetExpr
								? undefined
								: (payload.volumeDecimals ?? volumePrecision(selection, nextSource))
						},
						nextCandles
					);
					scheduleRecoveryRetry(reason, myGeneration);
					return;
				}

				const identityChanged =
					state.loadedInstrument !== targetSelection || state.loadedTimeframe !== nextTimeframe;
				recoveryAttempts = 0;
				livePaused = false;
				publishHistory(
					{
						loadedInstrument: targetSelection,
						loadedTimeframe: nextTimeframe,
						candles: nextCandles,
						stale: false,
						error: payload.error ?? null,
						errorCode: null,
						connectionStatus: 'reconnecting',
						priceDecimals: targetExpr
							? undefined
							: (payload.priceDecimals ?? precision(selection, nextSource)),
						volumeDecimals: targetExpr
							? undefined
							: (payload.volumeDecimals ?? volumePrecision(selection, nextSource))
					},
					nextCandles
				);
				if (!identityChanged) {
					liveClient?.subscribe(targetSource, state.loadedTimeframe);
				}
				startArchive();
			} catch (error) {
				if (!ownsRecovery()) return;
				const message = error instanceof Error ? error.message : 'Unable to load market data';
				const errorCode =
					typeof error === 'object' &&
					error !== null &&
					'code' in error &&
					typeof (error as { code?: unknown }).code === 'string'
						? (error as { code: string }).code
						: null;
				publish({
					error: message,
					errorCode,
					stale: true,
					connectionStatus: 'stale'
				});
				scheduleRecoveryRetry(reason, myGeneration);
			} finally {
				if (candleRequest === controller) {
					candleRequest = null;
				}
				if (recoveryInFlight === task) {
					recoveryInFlight = null;
				}
			}
		})();

		recoveryInFlight = task;
		return task;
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
	let liveGeneration = 0;
	function createLiveClient() {
		const generation = ++liveGeneration;
		return adapters.createLiveClient({
			onUpdate: (updates) => {
				if (generation === liveGeneration) handleLiveUpdates(updates);
			},
			onStatusChange: (connectionStatus) => {
				if (disposed || generation !== liveGeneration) return;
				if (livePaused && (connectionStatus === 'live' || connectionStatus === 'delayed')) {
					return;
				}
				publish({ connectionStatus });
			},
			onRecoveryRequired: ({ reason }) => {
				if (generation === liveGeneration) void runRecovery(reason);
			}
		});
	}
	return {
		start() {
			if (disposed || liveClient) return;
			liveClient = createLiveClient();
			const underlying = sourceInstrumentFor(state.loadedInstrument);
			if (underlying.startsWith('OKX:') && (!state.candles.length || state.stale))
				livePaused = true;
			else liveClient.connect(underlying, state.loadedTimeframe);
			startArchive();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			cancelArchive();
			cancelRecovery();
			candleRequest?.abort();
			for (const request of catalogRequests.values()) request.abort();
			liveClient?.disconnect();
		},
		requestRecovery(reason: LiveRecoveryReason) {
			return runRecovery(reason);
		},
		async select(selection: MarketSelection, options?: { force?: boolean }) {
			if (disposed) return;
			const { instrument, timeframe } = selection;
			const force = options?.force === true;
			const sameSelection =
				instrument === state.selectedInstrument && timeframe === state.selectedTimeframe;
			if (!force && sameSelection && candleRequest) return;
			if (
				!force &&
				sameSelection &&
				!state.error &&
				instrument === state.loadedInstrument &&
				timeframe === state.loadedTimeframe
			)
				return;
			cancelRecovery();
			cancelArchive();
			const targetExpr = resolveSingleExpression(instrument);
			const targetSource = targetExpr?.instruments[0] ?? instrument;
			const loadedSource = sourceInstrumentFor(state.loadedInstrument);
			if (
				!livePaused &&
				loadedSource.startsWith('OKX:') &&
				(instrument !== state.loadedInstrument || timeframe !== state.loadedTimeframe)
			) {
				livePaused = true;
				liveClient?.disconnect();
			}
			const previous = candleRequest;
			const controller = new AbortController();
			candleRequest = controller;
			previous?.abort();
			const ownsRequest = () => !disposed && candleRequest === controller;
			publish({
				unavailable: state.unavailable && instrument === state.selectedInstrument,
				selectedInstrument: instrument,
				selectedTimeframe: timeframe,
				loadingInstrument: instrument !== state.loadedInstrument,
				loadingTimeframe: instrument === state.loadedInstrument ? timeframe : null,
				error: instrument === state.loadedInstrument ? state.error : null,
				errorCode: instrument === state.loadedInstrument ? state.errorCode : null
			});
			const sourceRequestSelection: MarketSelection = state.unavailable
				? { ...selection, instrument: targetSource, cachedOnly: true }
				: { ...selection, instrument: targetSource };
			try {
				const payload = await adapters.transport.loadCandles(
					sourceRequestSelection,
					controller.signal
				);
				if (!ownsRequest()) return;
				requireMatchingCandles(payload, sourceRequestSelection);
				const { instrument: nextSource, timeframe: nextTimeframe } = payload;
				const identityChanged =
					state.loadedInstrument !== instrument || state.loadedTimeframe !== nextTimeframe;
				const nextRawCandles =
					!identityChanged && !livePaused && nextSource.startsWith('OKX:')
						? repairOkxHistory(rawSourceCandles, payload.candles)
						: payload.candles;
				const shouldResumeLive = livePaused && !payload.stale && !state.unavailable;
				if (shouldResumeLive || (identityChanged && !payload.stale && !state.unavailable)) {
					livePaused = false;
				}
				publishHistory(
					{
						loadedInstrument: instrument,
						loadedTimeframe: nextTimeframe,
						candles: nextRawCandles,
						stale: Boolean(payload.stale),
						error: payload.error ?? null,
						errorCode: null,
						priceDecimals: targetExpr
							? undefined
							: (payload.priceDecimals ?? precision(selection, nextSource)),
						volumeDecimals: targetExpr
							? undefined
							: (payload.volumeDecimals ?? volumePrecision(selection, nextSource))
					},
					nextRawCandles
				);
				if (shouldResumeLive && !identityChanged) {
					liveClient?.subscribe(targetSource, state.loadedTimeframe);
				}
			} catch (error) {
				if (!ownsRequest()) return;
				const message = error instanceof Error ? error.message : 'Unable to load market data';
				const errorCode =
					typeof error === 'object' &&
					error !== null &&
					'code' in error &&
					typeof (error as { code?: unknown }).code === 'string'
						? (error as { code: string }).code
						: null;
				if (instrument === state.loadedInstrument) {
					publish({ error: message, errorCode, stale: true });
				} else {
					publishHistory(
						{
							error: message,
							errorCode,
							stale: true,
							loadedInstrument: instrument,
							loadedTimeframe: timeframe,
							candles: [],
							priceDecimals: targetExpr ? undefined : precision(selection, targetSource),
							volumeDecimals: targetExpr ? undefined : volumePrecision(selection, targetSource)
						},
						[]
					);
				}
			} finally {
				if (ownsRequest()) {
					candleRequest = null;
					publish({ loadingInstrument: false, loadingTimeframe: null });
					startArchive();
				}
			}
		},
		async refresh() {
			if (disposed) return;
			const generation = regionGeneration;
			const selected = state.selectedInstrument;
			if (
				sourceInstrumentFor(selected).startsWith('OKX:') &&
				(!state.providers.okx || state.providers.okx.stale || state.unavailable)
			) {
				await loadCatalog('okx', state.unavailable);
				if (disposed || generation !== regionGeneration || state.selectedInstrument !== selected)
					return;
			}

			return this.select(
				{
					instrument: state.selectedInstrument,
					timeframe: state.selectedTimeframe,
					priceDecimals: state.priceDecimals,
					volumeDecimals: state.volumeDecimals
				},
				{ force: true }
			);
		},
		async changeOkxRegion() {
			if (disposed) return;
			const generation = ++regionGeneration;
			const selected = state.selectedInstrument;
			if (sourceInstrumentFor(selected).startsWith('OKX:')) {
				cancelArchive();
				cancelRecovery();
				candleRequest?.abort();
				candleRequest = null;
				livePaused = true;
				if (liveClient) {
					const previous = liveClient;
					liveClient = createLiveClient();
					previous.disconnect();
				}
				publishHistory(
					{
						loadedInstrument: selected,
						loadedTimeframe: state.selectedTimeframe,
						candles: [],
						priceDecimals: undefined,
						volumeDecimals: undefined,
						error: null,
						errorCode: null,
						unavailable: false,
						connectionStatus: 'reconnecting'
					},
					[]
				);
			}
			publish({ instruments: state.instruments.filter((item) => item.provider !== 'okx') });
			await loadCatalog('okx', true);
			if (
				!disposed &&
				generation === regionGeneration &&
				state.selectedInstrument === selected &&
				sourceInstrumentFor(selected).startsWith('OKX:')
			) {
				await this.select(
					{ instrument: selected, timeframe: state.selectedTimeframe },
					{ force: true }
				);
			}
		},
		async reconnectProvider() {
			if (disposed) return;
			cancelRecovery();
			livePaused = true;
			liveClient?.disconnect();
			publish({ connectionStatus: 'reconnecting' });
			return this.select(
				{
					instrument: state.selectedInstrument,
					timeframe: state.selectedTimeframe,
					priceDecimals: state.priceDecimals,
					volumeDecimals: state.volumeDecimals
				},
				{ force: true }
			);
		},
		disconnectProvider(message: string, errorCode: string | null = 'provider_unavailable') {
			if (disposed) return;
			cancelRecovery();
			cancelArchive();
			const previous = candleRequest;
			candleRequest = null;
			previous?.abort();
			livePaused = true;
			liveClient?.disconnect();
			publish({
				stale: true,
				connectionStatus: 'stale',
				error: message,
				errorCode,
				loadingInstrument: false,
				loadingTimeframe: null
			});
		},
		async ensureInstrumentsLoaded(options?: { force?: boolean; provider?: DataProvider }) {
			if (disposed) return;
			await Promise.all(
				(options?.provider ? [options.provider] : DATA_PROVIDERS).map(async (provider) => {
					const selected = state.selectedInstrument;
					const recovering =
						state.providers[provider]?.stale &&
						providerOwnsInstrument(provider, sourceInstrumentFor(selected));
					await loadCatalog(provider, options?.force === true);
					if (
						recovering &&
						selected === state.selectedInstrument &&
						!state.providers[provider]?.stale &&
						!state.unavailable &&
						state.stale &&
						!candleRequest
					)
						await this.refresh();
				})
			);
		},
		async refreshInstruments() {
			return this.ensureInstrumentsLoaded({ force: true });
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
