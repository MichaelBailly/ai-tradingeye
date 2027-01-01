import {
	evaluateExpressionCandle,
	getExpressionPeriodOpenTime,
	isValidChartSelection,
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

export interface ConstituentFeedStatus {
	instrument: string;
	status: ConnectionStatus;
	stale: boolean;
	unavailable: boolean;
	error: string | null;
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
	constituentStatuses: ConstituentFeedStatus[];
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

function constituentsFor(instrument: string): string[] {
	const parsed = parseResolvedExpression(instrument);
	return parsed ? parsed.instruments : [instrument];
}

function hasOkxConstituent(instrument: string): boolean {
	return constituentsFor(instrument).some((id) => id.startsWith('OKX:'));
}

function formatConstituentError(instrument: string, message: string): string {
	return message.includes(instrument) ? message : `${instrument}: ${message}`;
}

function extractErrorCode(error: unknown): string | null {
	return typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		typeof (error as { code?: unknown }).code === 'string'
		? (error as { code: string }).code
		: null;
}

function evaluateExpressionSeries(
	rawByInstrument: ReadonlyMap<string, Candle[]>,
	expression: ResolvedExpression | null,
	fallbackInstrument: string,
	timeframe: Timeframe
): Candle[] {
	if (!expression) {
		return rawByInstrument.get(fallbackInstrument) ?? [];
	}

	const ids = expression.instruments;
	if (ids.length === 1) {
		const id = ids[0];
		const source = rawByInstrument.get(id) ?? [];
		const evaluated: Candle[] = [];
		for (const candle of source) {
			const next = evaluateExpressionCandle(expression.ast, { [id]: candle });
			if (next) evaluated.push(next);
		}
		return evaluated;
	}

	const maps = ids.map((id) => {
		const byPeriod = new Map<number, Candle>();
		for (const candle of rawByInstrument.get(id) ?? []) {
			byPeriod.set(getExpressionPeriodOpenTime(id, candle.openTime, timeframe), candle);
		}
		return byPeriod;
	});

	const sharedPeriods: number[] = [];
	for (const periodOpenTime of maps[0].keys()) {
		let complete = true;
		for (let i = 1; i < ids.length; i += 1) {
			if (!maps[i].has(periodOpenTime)) {
				complete = false;
				break;
			}
		}
		if (complete) sharedPeriods.push(periodOpenTime);
	}
	sharedPeriods.sort((a, b) => a - b);

	const evaluated: Candle[] = [];
	for (const periodOpenTime of sharedPeriods) {
		const record: Record<string, Candle> = {};
		for (let i = 0; i < ids.length; i += 1) {
			record[ids[i]] = maps[i].get(periodOpenTime)!;
		}
		const next = evaluateExpressionCandle(expression.ast, record, periodOpenTime);
		if (next) evaluated.push(next);
	}
	return evaluated;
}

function aggregateConnectionStatus(
	constituents: readonly string[],
	statuses: ReadonlyMap<string, ConnectionStatus>
): ConnectionStatus {
	if (constituents.length <= 1) {
		return statuses.get(constituents[0] ?? '') ?? 'reconnecting';
	}
	let hasReconnecting = false;
	let hasDelayed = false;
	let hasLive = false;
	for (const id of constituents) {
		const status = statuses.get(id) ?? 'reconnecting';
		if (status === 'stale') return 'stale';
		if (status === 'reconnecting') hasReconnecting = true;
		else if (status === 'delayed') hasDelayed = true;
		else if (status === 'live') hasLive = true;
	}
	if (hasReconnecting) return 'reconnecting';
	if (hasDelayed) return 'delayed';
	if (hasLive) return 'live';
	return 'market_closed';
}

/** One page's market state. Construction and subscription never start I/O. */
export function createMarketDataSession(initial: MarketDataSeed, adapters: MarketDataAdapters) {
	let loadedExpression: ResolvedExpression | null = parseResolvedExpression(initial.instrument);
	const initialConstituents = loadedExpression
		? loadedExpression.instruments
		: [initial.instrument];
	let rawCandlesByInstrument = new Map<string, Candle[]>(
		initialConstituents.length === 1 ? [[initialConstituents[0], initial.candles]] : []
	);
	let state: MarketDataSnapshot = {
		unavailable: false,
		selectedInstrument: initial.instrument,
		loadedInstrument: initial.instrument,
		selectedTimeframe: initial.timeframe,
		loadedTimeframe: initial.timeframe,
		candles: evaluateExpressionSeries(
			rawCandlesByInstrument,
			loadedExpression,
			initial.instrument,
			initial.timeframe
		),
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
		status: initial.stale ? 'stale' : 'reconnecting',
		constituentStatuses: initialConstituents.map((id) => ({
			instrument: id,
			status: initial.stale ? 'stale' : 'reconnecting',
			stale: initial.stale,
			unavailable: false,
			error: initial.error
		}))
	};
	let mergesByInstrument = new Map<string, ReturnType<typeof createFormingCandleMerge>>(
		initialConstituents.map((id) => [
			id,
			createFormingCandleMerge({
				instrument: id,
				timeframe: initial.timeframe,
				candles: rawCandlesByInstrument.get(id) ?? []
			})
		])
	);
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
		const selectedSources = constituentsFor(selected);
		const matchingPairs = selectedSources.filter(
			(id) => providerOwnsInstrument(provider, id) && provider !== 'alpaca'
		);
		const confirmed =
			matchingPairs.length > 0 && payload && !payload.stale && providers[provider]?.available;
		const missingPairs = confirmed
			? matchingPairs.filter((id) => !results.some((item) => item.id === id))
			: [];
		if (confirmed) {
			for (const id of matchingPairs) {
				if (missingPairs.includes(id)) {
					confirmedUnavailableConstituents.add(id);
					constituentIssues.set(id, {
						stale: true,
						unavailable: true,
						error: `${id} is unavailable`
					});
				} else {
					confirmedUnavailableConstituents.delete(id);
					constituentIssues.delete(id);
				}
			}
		}
		const unavailable = confirmed
			? selectedSources.some((id) => confirmedUnavailableConstituents.has(id))
			: state.unavailable;
		if (unavailable && !state.unavailable) {
			cancelRecovery();
			cancelArchive();
			livePaused = true;
			disconnectAllLiveClients();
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
	const archiveRequests = new Map<string, AbortController>();
	const archiveTimers = new Map<string, ReturnType<typeof setTimeout>>();
	function cancelArchive() {
		for (const timer of archiveTimers.values()) clearTimeout(timer);
		archiveTimers.clear();
		for (const controller of archiveRequests.values()) controller.abort();
		archiveRequests.clear();
	}
	function startArchiveForConstituent(loadedSelection: string, loadedSource: string) {
		const existingTimer = archiveTimers.get(loadedSource);
		if (existingTimer !== undefined) {
			clearTimeout(existingTimer);
			archiveTimers.delete(loadedSource);
		}
		archiveRequests.get(loadedSource)?.abort();
		archiveRequests.delete(loadedSource);

		const sourceCandles = rawCandlesByInstrument.get(loadedSource) ?? [];
		if (
			!adapters.transport.backfillHistory ||
			disposed ||
			!liveClient ||
			state.unavailable ||
			state.error ||
			!sourceCandles.length ||
			!(
				loadedSource.startsWith('OKX:') ||
				(loadedSource.startsWith('KRAKEN:') && ['1D', '1W', '1M'].includes(state.loadedTimeframe))
			)
		)
			return;
		const sourceSelection = {
			instrument: loadedSource,
			timeframe: state.loadedTimeframe
		};
		const controller = new AbortController();
		archiveRequests.set(loadedSource, controller);
		if (loadedSource.startsWith('OKX:')) {
			const backfill = adapters.transport.backfillHistory.bind(adapters.transport);
			async function download() {
				while (!controller.signal.aborted) {
					const page = await backfill(sourceSelection, controller.signal);
					const currentRaw = rawCandlesByInstrument.get(loadedSource) ?? [];
					if (
						disposed ||
						controller.signal.aborted ||
						archiveRequests.get(loadedSource) !== controller ||
						page.instrument !== loadedSource ||
						page.timeframe !== sourceSelection.timeframe ||
						state.loadedInstrument !== loadedSelection ||
						state.loadedTimeframe !== sourceSelection.timeframe ||
						!page.candles.length ||
						!currentRaw.length
					)
						return;
					const first = currentRaw[0].openTime;
					const older = page.candles.filter((c) => c.openTime < first);
					if (!older.length) return;
					const merged = older.concat(currentRaw);
					const nextRawMap = new Map(rawCandlesByInstrument);
					nextRawMap.set(loadedSource, merged);
					publishHistory(
						{
							loadedInstrument: loadedSelection,
							loadedTimeframe: sourceSelection.timeframe,
							candles: merged
						},
						nextRawMap
					);
				}
			}
			void download().catch(() => {
				if (!controller.signal.aborted && !disposed) {
					archiveTimers.set(
						loadedSource,
						setTimeout(() => startArchiveForConstituent(loadedSelection, loadedSource), 300_000)
					);
				}
			});
			return;
		}
		const baseline = new Map(sourceCandles.map((c) => [c.openTime, c]));
		void adapters.transport
			.backfillHistory(sourceSelection, controller.signal)
			.then((payload) => {
				if (
					disposed ||
					archiveRequests.get(loadedSource) !== controller ||
					controller.signal.aborted ||
					payload.instrument !== loadedSource ||
					payload.timeframe !== state.loadedTimeframe ||
					state.loadedInstrument !== loadedSelection
				)
					return;
				const currentRaw = rawCandlesByInstrument.get(loadedSource) ?? [];
				const merged = new Map(payload.candles.map((candle) => [candle.openTime, candle]));
				for (const candle of currentRaw) {
					if (!candle.isClosed || candle !== baseline.get(candle.openTime))
						merged.set(candle.openTime, candle);
				}
				const sorted = [...merged.values()].sort((a, b) => a.openTime - b.openTime);
				const nextRawMap = new Map(rawCandlesByInstrument);
				nextRawMap.set(loadedSource, sorted);
				publishHistory(
					{
						loadedInstrument: loadedSelection,
						loadedTimeframe: state.loadedTimeframe,
						candles: sorted
					},
					nextRawMap
				);
				if (archiveRequests.get(loadedSource) === controller) {
					archiveTimers.set(
						loadedSource,
						setTimeout(
							() => startArchiveForConstituent(loadedSelection, loadedSource),
							payload.stale ? 300_000 : 86_400_000
						)
					);
				}
			})
			.catch(() => {
				if (archiveRequests.get(loadedSource) === controller && !disposed) {
					archiveTimers.set(
						loadedSource,
						setTimeout(() => startArchiveForConstituent(loadedSelection, loadedSource), 300_000)
					);
				}
			});
	}
	function startArchive() {
		cancelArchive();
		const loadedSelection = state.loadedInstrument;
		for (const id of constituentsFor(loadedSelection)) {
			startArchiveForConstituent(loadedSelection, id);
		}
	}
	let disposed = false;
	let liveClient: LiveClient | null = null;
	let primaryLiveInstrument: string | null = null;
	let extraLiveGeneration = 0;
	const extraLiveClients = new Map<string, LiveClient>();
	const constituentStatuses = new Map<string, ConnectionStatus>();
	const constituentIssues = new Map<
		string,
		{ stale: boolean; unavailable: boolean; error: string | null }
	>();
	const confirmedUnavailableConstituents = new Set<string>();
	let livePaused = false;
	function buildConstituentStatuses(instrument: string): ConstituentFeedStatus[] {
		return constituentsFor(instrument).map((id) => {
			const issue = constituentIssues.get(id);
			const liveStatus = constituentStatuses.get(id) ?? 'reconnecting';
			const stale = Boolean(issue?.stale);
			const unavailable = Boolean(issue?.unavailable);
			return {
				instrument: id,
				status: stale || unavailable ? 'stale' : liveStatus,
				stale,
				unavailable,
				error: issue?.error ?? null
			};
		});
	}
	let recoveryInFlight: Promise<void> | null = null;
	let recoveryRetryTimer: ReturnType<typeof setTimeout> | null = null;
	let recoveryAttempts = 0;
	let recoveryGeneration = 0;
	const initialRecoveryBackoffMs = adapters.initialRecoveryBackoffMs ?? 1_000;
	const maxRecoveryBackoffMs = adapters.maxRecoveryBackoffMs ?? 30_000;
	const listeners = new Set<(value: MarketDataSnapshot) => void>();
	function disconnectExtraLiveClients() {
		extraLiveGeneration += 1;
		for (const client of extraLiveClients.values()) {
			client.disconnect();
		}
		extraLiveClients.clear();
	}
	function disconnectAllLiveClients() {
		disconnectExtraLiveClients();
		liveClient?.disconnect();
	}
	function subscribeLiveForLoaded(useConnect = false) {
		if (!liveClient) return;
		const constituents = constituentsFor(state.loadedInstrument);
		const timeframe = state.loadedTimeframe;
		disconnectExtraLiveClients();
		constituentStatuses.clear();
		primaryLiveInstrument = constituents[0] ?? null;
		if (primaryLiveInstrument) {
			constituentStatuses.set(primaryLiveInstrument, 'reconnecting');
			if (useConnect) liveClient.connect(primaryLiveInstrument, timeframe);
			else liveClient.subscribe(primaryLiveInstrument, timeframe);
		}
		if (constituents.length > 1) {
			const batchGeneration = ++extraLiveGeneration;
			for (let i = 1; i < constituents.length; i += 1) {
				const constituentId = constituents[i];
				constituentStatuses.set(constituentId, 'reconnecting');
				const client = adapters.createLiveClient({
					onUpdate: (updates) => {
						if (batchGeneration === extraLiveGeneration) handleLiveUpdates(constituentId, updates);
					},
					onStatusChange: (connectionStatus) => {
						if (disposed || batchGeneration !== extraLiveGeneration) return;
						handleLiveStatus(constituentId, connectionStatus);
					},
					onRecoveryRequired: ({ reason }) => {
						if (batchGeneration === extraLiveGeneration) void runRecovery(reason);
					}
				});
				extraLiveClients.set(constituentId, client);
				client.connect(constituentId, timeframe);
			}
		}
	}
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
			subscribeLiveForLoaded(false);
		}
		state.constituentStatuses = buildConstituentStatuses(state.loadedInstrument);
		for (const listener of listeners) listener(state);
	}
	function publishHistory(
		patch: Pick<MarketDataSnapshot, 'loadedInstrument' | 'loadedTimeframe' | 'candles'> &
			Partial<MarketDataSnapshot>,
		sourceMap?: Map<string, Candle[]>
	) {
		loadedExpression = parseResolvedExpression(patch.loadedInstrument);
		const constituents = loadedExpression ? loadedExpression.instruments : [patch.loadedInstrument];
		rawCandlesByInstrument =
			sourceMap ??
			new Map<string, Candle[]>(
				constituents.length === 1 ? [[constituents[0], patch.candles]] : []
			);
		mergesByInstrument = new Map(
			constituents.map((id) => [
				id,
				createFormingCandleMerge({
					instrument: id,
					timeframe: patch.loadedTimeframe,
					candles: rawCandlesByInstrument.get(id) ?? []
				})
			])
		);
		const evaluated = evaluateExpressionSeries(
			rawCandlesByInstrument,
			loadedExpression,
			patch.loadedInstrument,
			patch.loadedTimeframe
		);
		publish({ ...patch, candles: evaluated });
	}
	function hasExpressionConstituentFailure(): boolean {
		if (!loadedExpression) return false;
		return loadedExpression.instruments.some((id) => {
			const issue = constituentIssues.get(id);
			return Boolean(issue?.unavailable || issue?.stale || constituentStatuses.get(id) === 'stale');
		});
	}
	function handleLiveUpdates(constituentId: string | null, updates: LiveOhlcUpdate[]) {
		if (disposed || livePaused || !constituentId || hasExpressionConstituentFailure()) return;
		const merge = mergesByInstrument.get(constituentId);
		if (!merge) return;
		const currentRaw = rawCandlesByInstrument.get(constituentId) ?? [];
		const nextRaw = merge.apply(updates);
		if (nextRaw !== currentRaw) {
			rawCandlesByInstrument.set(constituentId, nextRaw);
			publish({
				candles: evaluateExpressionSeries(
					rawCandlesByInstrument,
					loadedExpression,
					state.loadedInstrument,
					state.loadedTimeframe
				)
			});
		}
	}
	function handleLiveStatus(constituentId: string | null, nextStatus: ConnectionStatus) {
		if (disposed || !constituentId) return;
		if (livePaused && (nextStatus === 'live' || nextStatus === 'delayed')) {
			return;
		}
		constituentStatuses.set(constituentId, nextStatus);
		const constituents = constituentsFor(state.loadedInstrument);
		if (loadedExpression && nextStatus === 'stale') {
			const message = `${constituentId} feed is unavailable`;
			constituentIssues.set(constituentId, {
				stale: true,
				unavailable: true,
				error: message
			});
			publish({
				stale: true,
				error: state.error ?? message,
				connectionStatus: aggregateConnectionStatus(constituents, constituentStatuses)
			});
			return;
		}
		if (
			loadedExpression &&
			(nextStatus === 'live' || nextStatus === 'delayed') &&
			constituentIssues.has(constituentId)
		) {
			publish({ connectionStatus: aggregateConnectionStatus(constituents, constituentStatuses) });
			void runRecovery('upstream_reconnect');
			return;
		}
		publish({ connectionStatus: aggregateConnectionStatus(constituents, constituentStatuses) });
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
	type ConstituentFetchResult =
		| { ok: false; error: string; errorCode: string | null }
		| {
				ok: true;
				payloads: CandlesResponse[];
				primaryPayload: CandlesResponse;
				nextTimeframe: Timeframe;
				nextRawMap: Map<string, Candle[]>;
				anyStale: boolean;
				error: string | null;
		  };

	async function fetchConstituentCandles(options: {
		constituents: readonly string[];
		isExpression: boolean;
		buildRequest: (id: string) => MarketSelection;
		signal: AbortSignal;
		isCurrent: () => boolean;
		shouldRepairOkx: (payload: CandlesResponse, nextTimeframe: Timeframe) => boolean;
	}): Promise<ConstituentFetchResult | null> {
		const { constituents, isExpression, buildRequest, signal, isCurrent, shouldRepairOkx } =
			options;
		const settled = await Promise.allSettled(
			constituents.map(async (id) => {
				const req = buildRequest(id);
				const payload = await adapters.transport.loadCandles(req, signal);
				requireMatchingCandles(payload, req);
				return payload;
			})
		);
		if (!isCurrent()) return null;

		const failures: Array<{ instrument: string; message: string; errorCode: string | null }> = [];
		const payloads: CandlesResponse[] = [];
		for (let i = 0; i < settled.length; i += 1) {
			const outcome = settled[i];
			const id = constituents[i];
			if (outcome.status === 'fulfilled') {
				payloads.push(outcome.value);
			} else {
				const err: unknown = outcome.reason;
				failures.push({
					instrument: id,
					message: err instanceof Error ? err.message : 'Unable to load market data',
					errorCode: extractErrorCode(err)
				});
			}
		}

		if (failures.length > 0) {
			for (const payload of payloads) {
				constituentIssues.delete(payload.instrument);
			}
			for (const failure of failures) {
				constituentIssues.set(failure.instrument, {
					stale: true,
					unavailable: true,
					error: failure.message
				});
			}
			const error = isExpression
				? failures.map((f) => formatConstituentError(f.instrument, f.message)).join('; ')
				: failures[0].message;
			const errorCode = failures.find((f) => f.errorCode)?.errorCode ?? null;
			return { ok: false, error, errorCode };
		}

		const nextTimeframe = payloads[0].timeframe;
		const nextRawMap = new Map<string, Candle[]>();
		for (const payload of payloads) {
			const currentRaw = rawCandlesByInstrument.get(payload.instrument) ?? [];
			const nextCandles = shouldRepairOkx(payload, nextTimeframe)
				? repairOkxHistory(currentRaw, payload.candles)
				: payload.candles;
			nextRawMap.set(payload.instrument, nextCandles);
		}
		const stalePayloads = payloads.filter((p) => Boolean(p.stale));
		const anyStale = stalePayloads.length > 0;
		const error = isExpression
			? stalePayloads
					.map((p) =>
						formatConstituentError(p.instrument, p.error ?? `${p.instrument} data is stale`)
					)
					.join('; ') || null
			: (payloads.find((p) => p.error)?.error ?? null);
		for (const payload of payloads) {
			if (payload.stale) {
				constituentIssues.set(payload.instrument, {
					stale: true,
					unavailable: true,
					error: payload.error ?? `${payload.instrument} data is stale`
				});
			} else {
				constituentIssues.delete(payload.instrument);
			}
		}
		return {
			ok: true,
			payloads,
			primaryPayload: payloads[0],
			nextTimeframe,
			nextRawMap,
			anyStale,
			error
		};
	}

	function runRecovery(reason: LiveRecoveryReason, expectedGeneration?: number): Promise<void> {
		if (disposed || state.unavailable) return Promise.resolve();
		if (
			candleRequest !== null &&
			(state.selectedInstrument !== state.loadedInstrument ||
				state.selectedTimeframe !== state.loadedTimeframe)
		) {
			livePaused = true;
			disconnectAllLiveClients();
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
		disconnectAllLiveClients();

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
		const targetExpr = parseResolvedExpression(targetSelection);
		const constituents = targetExpr ? targetExpr.instruments : [targetSelection];
		const baseSelection: MarketSelection = {
			instrument: constituents[0],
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
				const result = await fetchConstituentCandles({
					constituents,
					isExpression: targetExpr !== null,
					buildRequest: (id) => ({
						...baseSelection,
						instrument: id,
						priceDecimals: targetExpr ? undefined : state.priceDecimals,
						volumeDecimals: targetExpr ? undefined : state.volumeDecimals
					}),
					signal: controller.signal,
					isCurrent: ownsRecovery,
					shouldRepairOkx: (payload, nextTimeframe) =>
						payload.instrument.startsWith('OKX:') &&
						targetSelection === state.loadedInstrument &&
						nextTimeframe === state.loadedTimeframe
				});
				if (!result) return;

				if (!result.ok) {
					publish({
						error: result.error,
						errorCode: result.errorCode,
						stale: true,
						connectionStatus: 'stale'
					});
					scheduleRecoveryRetry(reason, myGeneration);
					return;
				}

				const { primaryPayload, nextTimeframe, nextRawMap, anyStale, error: firstError } = result;
				if (anyStale) {
					if (
						targetExpr &&
						state.candles.length > 0 &&
						targetSelection === state.loadedInstrument
					) {
						publish({
							stale: true,
							error: firstError,
							errorCode: null,
							connectionStatus: 'stale'
						});
					} else {
						publishHistory(
							{
								loadedInstrument: targetSelection,
								loadedTimeframe: nextTimeframe,
								candles: [],
								stale: true,
								error: firstError,
								errorCode: null,
								connectionStatus: 'stale',
								priceDecimals: targetExpr
									? undefined
									: (primaryPayload.priceDecimals ??
										precision(baseSelection, primaryPayload.instrument)),
								volumeDecimals: targetExpr
									? undefined
									: (primaryPayload.volumeDecimals ??
										volumePrecision(baseSelection, primaryPayload.instrument))
							},
							nextRawMap
						);
					}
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
						candles: [],
						stale: false,
						error: firstError,
						errorCode: null,
						connectionStatus: 'reconnecting',
						priceDecimals: targetExpr
							? undefined
							: (primaryPayload.priceDecimals ??
								precision(baseSelection, primaryPayload.instrument)),
						volumeDecimals: targetExpr
							? undefined
							: (primaryPayload.volumeDecimals ??
								volumePrecision(baseSelection, primaryPayload.instrument))
					},
					nextRawMap
				);
				if (!identityChanged) {
					subscribeLiveForLoaded(false);
				}
				startArchive();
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
				if (generation === liveGeneration) handleLiveUpdates(primaryLiveInstrument, updates);
			},
			onStatusChange: (connectionStatus) => {
				if (disposed || generation !== liveGeneration) return;
				handleLiveStatus(primaryLiveInstrument, connectionStatus);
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
			if (hasOkxConstituent(state.loadedInstrument) && (!state.candles.length || state.stale))
				livePaused = true;
			else subscribeLiveForLoaded(true);
			startArchive();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			cancelArchive();
			cancelRecovery();
			candleRequest?.abort();
			for (const request of catalogRequests.values()) request.abort();
			disconnectAllLiveClients();
		},
		requestRecovery(reason: LiveRecoveryReason) {
			return runRecovery(reason);
		},
		async select(selection: MarketSelection, options?: { force?: boolean }) {
			if (disposed) return;
			const { instrument, timeframe } = selection;
			if (!isValidChartSelection(instrument)) return;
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
			const targetExpr = parseResolvedExpression(instrument);
			const targetConstituents = targetExpr ? targetExpr.instruments : [instrument];
			if (
				!livePaused &&
				hasOkxConstituent(state.loadedInstrument) &&
				(instrument !== state.loadedInstrument || timeframe !== state.loadedTimeframe)
			) {
				livePaused = true;
				disconnectAllLiveClients();
			}
			const previous = candleRequest;
			const controller = new AbortController();
			candleRequest = controller;
			previous?.abort();
			const ownsRequest = () => !disposed && candleRequest === controller;
			if (instrument !== state.selectedInstrument) {
				confirmedUnavailableConstituents.clear();
			}
			publish({
				unavailable: state.unavailable && instrument === state.selectedInstrument,
				selectedInstrument: instrument,
				selectedTimeframe: timeframe,
				loadingInstrument: instrument !== state.loadedInstrument,
				loadingTimeframe: instrument === state.loadedInstrument ? timeframe : null,
				error: instrument === state.loadedInstrument ? state.error : null,
				errorCode: instrument === state.loadedInstrument ? state.errorCode : null
			});
			try {
				const result = await fetchConstituentCandles({
					constituents: targetConstituents,
					isExpression: targetExpr !== null,
					buildRequest: (id) =>
						state.unavailable
							? { ...selection, instrument: id, cachedOnly: true }
							: { ...selection, instrument: id },
					signal: controller.signal,
					isCurrent: ownsRequest,
					shouldRepairOkx: (payload, nextTimeframe) =>
						!livePaused &&
						payload.instrument.startsWith('OKX:') &&
						state.loadedInstrument === instrument &&
						state.loadedTimeframe === nextTimeframe
				});
				if (!result) return;

				if (!result.ok) {
					if (instrument === state.loadedInstrument) {
						publish({
							error: result.error,
							errorCode: result.errorCode,
							stale: true,
							...(targetExpr ? { connectionStatus: 'stale' as const } : {})
						});
					} else {
						if (targetExpr) {
							livePaused = true;
							disconnectAllLiveClients();
						}
						publishHistory(
							{
								error: result.error,
								errorCode: result.errorCode,
								stale: true,
								...(targetExpr ? { connectionStatus: 'stale' as const } : {}),
								loadedInstrument: instrument,
								loadedTimeframe: timeframe,
								candles: [],
								priceDecimals: targetExpr ? undefined : precision(selection, targetConstituents[0]),
								volumeDecimals: targetExpr
									? undefined
									: volumePrecision(selection, targetConstituents[0])
							},
							new Map()
						);
					}
					return;
				}

				const { primaryPayload, nextTimeframe, nextRawMap, anyStale, error: firstError } = result;
				const identityChanged =
					state.loadedInstrument !== instrument || state.loadedTimeframe !== nextTimeframe;
				if (targetExpr && anyStale) {
					livePaused = true;
					disconnectAllLiveClients();
					if (!identityChanged && state.candles.length > 0) {
						publish({
							stale: true,
							error: firstError,
							errorCode: null,
							connectionStatus: 'stale'
						});
						return;
					}
				}
				const hadExpressionStale = targetExpr !== null && state.stale;
				const shouldResumeLive =
					(livePaused || hadExpressionStale) && !anyStale && !state.unavailable;
				if (shouldResumeLive || (identityChanged && !anyStale && !state.unavailable)) {
					livePaused = false;
				}
				publishHistory(
					{
						loadedInstrument: instrument,
						loadedTimeframe: nextTimeframe,
						candles: [],
						stale: anyStale,
						error: firstError,
						errorCode: null,
						...(targetExpr && anyStale ? { connectionStatus: 'stale' as const } : {}),
						priceDecimals: targetExpr
							? undefined
							: (primaryPayload.priceDecimals ?? precision(selection, primaryPayload.instrument)),
						volumeDecimals: targetExpr
							? undefined
							: (primaryPayload.volumeDecimals ??
								volumePrecision(selection, primaryPayload.instrument))
					},
					nextRawMap
				);
				if (shouldResumeLive && !identityChanged) {
					subscribeLiveForLoaded(false);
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
				hasOkxConstituent(selected) &&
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
			if (hasOkxConstituent(selected)) {
				cancelArchive();
				cancelRecovery();
				candleRequest?.abort();
				candleRequest = null;
				livePaused = true;
				disconnectExtraLiveClients();
				if (liveClient) {
					const previous = liveClient;
					liveClient = createLiveClient();
					previous.disconnect();
				}
				for (const id of constituentsFor(selected)) {
					if (id.startsWith('OKX:')) {
						confirmedUnavailableConstituents.delete(id);
					}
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
						unavailable: constituentsFor(selected).some((id) =>
							confirmedUnavailableConstituents.has(id)
						),
						connectionStatus: 'reconnecting'
					},
					new Map()
				);
			}
			publish({ instruments: state.instruments.filter((item) => item.provider !== 'okx') });
			await loadCatalog('okx', true);
			if (
				!disposed &&
				generation === regionGeneration &&
				state.selectedInstrument === selected &&
				hasOkxConstituent(selected)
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
			disconnectAllLiveClients();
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
		disconnectProvider(
			message: string,
			errorCode: string | null = 'provider_unavailable',
			provider?: DataProvider
		) {
			if (disposed) return;
			cancelRecovery();
			cancelArchive();
			const previous = candleRequest;
			candleRequest = null;
			previous?.abort();
			livePaused = true;
			disconnectAllLiveClients();
			const affected = constituentsFor(state.loadedInstrument).filter(
				(id) => !provider || providerOwnsInstrument(provider, id)
			);
			for (const id of affected) {
				constituentIssues.set(id, {
					stale: true,
					unavailable: true,
					error: message
				});
			}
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
						constituentsFor(selected).some((id) => providerOwnsInstrument(provider, id));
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
