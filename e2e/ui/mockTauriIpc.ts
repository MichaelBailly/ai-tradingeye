import type { Page } from '@playwright/test';
import type { DesktopPreferences, ProviderConfiguration } from '../../src/lib/ipc/types.ts';
import {
	cloneDesktopPreferences,
	DEFAULT_DESKTOP_PREFERENCES
} from '../../src/lib/preferences/desktop.ts';
import type { Drawing } from '../../src/lib/types/drawings.ts';
import type { DrawingTemplate } from '../../src/lib/types/drawingTemplates.ts';

export interface MockTauriOptions {
	startupMode?: 'ready' | 'initializing_then_ready' | 'storage_failure_then_ready';
	alpacaConfigured?: boolean;
	alpacaFeed?: 'delayed_sip' | 'sip' | 'iex';
	alpacaPaper?: boolean;
	initialInstrument?: string;
	initialTimeframe?: '1H' | '4H' | '1D' | '1W' | '1M';
	preferencesLoadWarning?: string | null;
	initialPrepareShutdownMode?: 'ready' | 'timeout_then_ready' | 'write_failure_then_ready';
}

interface PersistedMockState {
	preferences: DesktopPreferences;
	providerConfig: ProviderConfiguration;
	drawings: Drawing[];
	templates: DrawingTemplate[];
	nextDrawingId: number;
	nextTemplateId: number;
}

export async function installMockTauriIpc(
	page: Page,
	options: MockTauriOptions = {}
): Promise<void> {
	const defaultPreferences = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	if (options.initialInstrument) defaultPreferences.instrument = options.initialInstrument;
	if (options.initialTimeframe) defaultPreferences.timeframe = options.initialTimeframe;

	await page.addInitScript(
		({ opts, defaultPrefs }: { opts: MockTauriOptions; defaultPrefs: DesktopPreferences }) => {
			const STORAGE_KEY = '__tradingeye_mock_tauri_state_v1__';

			const nowSec = Math.floor(Date.now() / 1000);
			const currentHourOpenSec = Math.floor(nowSec / 3600) * 3600;
			const currentDayOpenSec = Math.floor(nowSec / 86400) * 86400;
			const nowDate = new Date(nowSec * 1000);
			const currentMonthOpenSec = Math.floor(
				Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1) / 1000
			);

			function makeIpcError(code: string, message: string): Error & { code: string } {
				return Object.assign(new Error(message), { code });
			}

			function asString(value: unknown, fallback = ''): string {
				return typeof value === 'string' ? value : fallback;
			}

			function loadPersistedState(): PersistedMockState {
				try {
					const raw = window.sessionStorage.getItem(STORAGE_KEY);
					if (raw) return JSON.parse(raw) as PersistedMockState;
				} catch {
					// ignore storage errors
				}
				return {
					preferences: structuredClone(defaultPrefs),
					providerConfig: {
						alpaca: {
							configured: opts.alpacaConfigured ?? false,
							feed: opts.alpacaFeed ?? 'delayed_sip',
							paper: opts.alpacaPaper ?? true
						}
					},
					drawings: [],
					templates: [],
					nextDrawingId: 1,
					nextTemplateId: 1
				};
			}

			const persisted: PersistedMockState = loadPersistedState();
			function savePersistedState(): void {
				try {
					window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
				} catch {
					// ignore storage errors
				}
			}

			const INSTRUMENTS = [
				{
					id: 'KRAKEN:BTC/USD',
					provider: 'kraken',
					assetClass: 'crypto',
					exchange: 'KRAKEN',
					symbol: 'BTC/USD',
					displayName: 'BTC/USD',
					base: 'BTC',
					quote: 'USD',
					wireSymbol: 'BTC/USD',
					priceDecimals: 1,
					volumeDecimals: 8
				},
				{
					id: 'KRAKEN:ETH/USD',
					provider: 'kraken',
					assetClass: 'crypto',
					exchange: 'KRAKEN',
					symbol: 'ETH/USD',
					displayName: 'ETH/USD',
					base: 'ETH',
					quote: 'USD',
					wireSymbol: 'ETH/USD',
					priceDecimals: 2,
					volumeDecimals: 8
				},
				{
					id: 'NASDAQ:AAPL',
					provider: 'alpaca',
					assetClass: 'us_equity',
					exchange: 'NASDAQ',
					symbol: 'AAPL',
					displayName: 'Apple Inc.',
					base: null,
					quote: null,
					wireSymbol: 'AAPL',
					priceDecimals: 2,
					volumeDecimals: 0
				},
				{
					id: 'NYSE:BRK.B',
					provider: 'alpaca',
					assetClass: 'us_equity',
					exchange: 'NYSE',
					symbol: 'BRK.B',
					displayName: 'Berkshire Hathaway Inc. Class B',
					base: null,
					quote: null,
					wireSymbol: 'BRK.B',
					priceDecimals: 2,
					volumeDecimals: 0
				}
			];

			function makeSeries(instrument: string, timeframe: string, closeOverride?: number) {
				const basePrice =
					instrument === 'KRAKEN:ETH/USD'
						? 3200
						: instrument === 'NASDAQ:AAPL'
							? 210
							: instrument === 'NYSE:BRK.B'
								? 435
								: 42000;
				if (timeframe === '1M') {
					return [
						{
							openTime: currentMonthOpenSec - 31 * 86400,
							open: basePrice - 500,
							high: basePrice + 400,
							low: basePrice - 700,
							close: basePrice,
							volume: 1500,
							isClosed: true
						},
						{
							openTime: currentMonthOpenSec,
							open: basePrice,
							high: basePrice + 800,
							low: basePrice - 300,
							close: closeOverride ?? basePrice + 350,
							volume: 1200,
							isClosed: false
						}
					];
				}
				const step =
					timeframe === '1H'
						? 3600
						: timeframe === '4H'
							? 14400
							: timeframe === '1W'
								? 7 * 86400
								: 86400;
				const latestOpen = timeframe === '1H' ? currentHourOpenSec : currentDayOpenSec;
				return Array.from({ length: 24 }, (_, idx) => {
					const offset = 23 - idx;
					const open = basePrice + idx * (basePrice > 1000 ? 40 : 0.8);
					const close =
						idx === 23 && closeOverride !== undefined
							? closeOverride
							: open + (idx % 2 === 0 ? 15 : -8);
					return {
						openTime: latestOpen - offset * step,
						open,
						high: Math.max(open, close) + 20,
						low: Math.min(open, close) - 20,
						close,
						volume: 100 + idx * 5,
						isClosed: idx < 23
					};
				});
			}

			let nextCallbackId = 1;
			const callbacks = new Map<number, (payload: unknown) => void>();
			const eventListeners = new Map<string, Map<number, number>>();
			let nextEventId = 1;

			let startupCalls = 0;
			let startupRetried = false;
			let loadCandlesCalls = 0;
			let finishHistory: (() => void) | null = null;
			let nextCandlesCloseOverride: number | undefined = undefined;
			let nextCandlesStale = false;
			let prepareShutdownCalls = 0;
			let prepareShutdownMode = opts.initialPrepareShutdownMode ?? 'ready';
			let windowDestroyed = false;

			const liveSubscriptions: Array<{
				token: { id: string; generation: number };
				instrument: string;
				timeframe: string;
				channelId: number;
				nextMessageIndex: number;
				ackedSequences: number[];
			}> = [];
			const unsubscribedTokens: Array<{ id: string; generation: number }> = [];

			function extractChannelId(onEvent: unknown): number {
				if (typeof onEvent === 'object' && onEvent !== null && 'id' in onEvent) {
					return Number((onEvent as { id: number }).id);
				}
				if (typeof onEvent === 'string' && onEvent.startsWith('__CHANNEL__:')) {
					return Number(onEvent.slice('__CHANNEL__:'.length));
				}
				throw new Error(`Invalid Channel argument: ${typeof onEvent}`);
			}

			function emitToChannel(
				sub: (typeof liveSubscriptions)[number],
				sequence: number,
				records: unknown[]
			): void {
				const cb = callbacks.get(sub.channelId);
				if (!cb) return;
				cb({
					index: sub.nextMessageIndex++,
					message: {
						subscription: sub.token,
						sequence,
						records
					}
				});
			}

			function mockInvoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
				if (cmd === 'plugin:event|listen') {
					const event = asString(args.event);
					const handler = Number(args.handler);
					const eventId = nextEventId++;
					if (!eventListeners.has(event)) eventListeners.set(event, new Map());
					eventListeners.get(event)!.set(eventId, handler);
					return Promise.resolve(eventId);
				}
				if (cmd === 'plugin:event|unlisten') {
					const event = asString(args.event);
					const eventId = Number(args.eventId);
					eventListeners.get(event)?.delete(eventId);
					return Promise.resolve(null);
				}
				if (cmd === 'plugin:window|destroy') {
					windowDestroyed = true;
					return Promise.resolve(null);
				}

				if (cmd === 'get_startup_state') {
					startupCalls += 1;
					if (opts.startupMode === 'initializing_then_ready' && startupCalls === 1) {
						return Promise.resolve({ state: 'initializing' });
					}
					if (opts.startupMode === 'storage_failure_then_ready' && !startupRetried) {
						return Promise.reject(
							makeIpcError(
								'storage_failure',
								'Local database could not be opened. Existing files were preserved.'
							)
						);
					}
					return Promise.resolve({ state: 'ready' });
				}

				if (cmd === 'retry_startup') {
					if (opts.startupMode === 'storage_failure_then_ready' && !startupRetried) {
						startupRetried = true;
						return Promise.resolve({ state: 'initializing' });
					}
					return Promise.resolve({ state: 'ready' });
				}

				if (cmd === 'load_preferences') {
					return Promise.resolve({
						preferences: structuredClone(persisted.preferences),
						warning: opts.preferencesLoadWarning ?? null
					});
				}

				if (cmd === 'save_preferences') {
					persisted.preferences = structuredClone(args.preferences as DesktopPreferences);
					savePersistedState();
					return Promise.resolve(null);
				}

				if (cmd === 'list_instruments') {
					const q = asString(args.query).trim().toLowerCase();
					const alpacaAvailable = persisted.providerConfig.alpaca.configured;
					const available = INSTRUMENTS.filter(
						(i) => i.provider === 'kraken' || alpacaAvailable
					).filter(
						(i) =>
							!q ||
							i.symbol.toLowerCase().includes(q) ||
							i.displayName.toLowerCase().includes(q) ||
							i.id.toLowerCase().includes(q)
					);
					return Promise.resolve({
						instruments: available,
						stale: false,
						syncedAt: Date.now(),
						providers: {
							kraken: { available: true },
							alpaca: alpacaAvailable
								? { available: true }
								: { available: false, reason: 'Configure Alpaca in settings to enable US Stocks' }
						}
					});
				}

				if (cmd === 'backfill_history') {
					return new Promise((resolve) => {
						finishHistory = () => {
							const series = makeSeries(asString(args.instrument), asString(args.timeframe));
							const older = { ...series[0], openTime: series[0].openTime - 86400, isClosed: true };
							resolve({
								instrument: args.instrument,
								timeframe: args.timeframe,
								candles: [older, ...series],
								stale: false
							});
						};
					});
				}
				if (cmd === 'cancel_history') {
					finishHistory = null;
					return Promise.resolve();
				}
				if (cmd === 'load_candles') {
					loadCandlesCalls += 1;
					const instrument = asString(args.instrument, 'KRAKEN:BTC/USD');
					const timeframe = asString(args.timeframe, '1D');
					const isStock = !instrument.startsWith('KRAKEN:');
					if (isStock && !persisted.providerConfig.alpaca.configured) {
						return Promise.reject(
							makeIpcError(
								'provider_unavailable',
								`No data provider available for instrument "${instrument}".`
							)
						);
					}
					const stale = nextCandlesStale;
					const closeOverride = nextCandlesCloseOverride;
					nextCandlesStale = false;
					return Promise.resolve({
						instrument,
						timeframe,
						candles: makeSeries(instrument, timeframe, closeOverride),
						stale,
						error: stale ? 'Upstream temporarily unavailable; showing cached candles.' : undefined
					});
				}

				if (cmd === 'list_drawings') {
					const instrument = asString(args.instrument);
					return Promise.resolve({
						instrument,
						drawings: persisted.drawings.filter((d) => d.instrument === instrument)
					});
				}

				if (cmd === 'create_drawing') {
					const input = args.input as {
						instrument: string;
						type: Drawing['type'];
						points: Drawing['points'];
						style?: Record<string, unknown>;
					};
					const id = `mock-drawing-${persisted.nextDrawingId++}`;
					const now = Date.now();
					const defaults =
						input.type === 'fibonacci_retracement'
							? persisted.preferences.drawingDefaults.fibonacciRetracement
							: input.type === 'ray'
								? persisted.preferences.drawingDefaults.ray
								: persisted.preferences.drawingDefaults.rectangle;
					const created = {
						id,
						instrument: input.instrument,
						type: input.type,
						points: input.points,
						style: { ...defaults, ...input.style },
						createdAt: now,
						updatedAt: now
					} as Drawing;
					persisted.drawings.push(created);
					savePersistedState();
					return Promise.resolve(created);
				}

				if (cmd === 'update_drawing') {
					const id = asString(args.id);
					const patch = args.input as {
						points?: Drawing['points'];
						style?: Record<string, unknown>;
					};
					const idx = persisted.drawings.findIndex((d) => d.id === id);
					if (idx < 0) return Promise.reject(makeIpcError('not_found', 'Drawing not found.'));
					const existing = persisted.drawings[idx];
					const updated = {
						...existing,
						points: patch.points ?? existing.points,
						style: patch.style ? { ...existing.style, ...patch.style } : existing.style,
						updatedAt: Date.now()
					} as Drawing;
					persisted.drawings[idx] = updated;
					savePersistedState();
					return Promise.resolve(updated);
				}

				if (cmd === 'delete_drawing') {
					const id = asString(args.id);
					persisted.drawings = persisted.drawings.filter((d) => d.id !== id);
					savePersistedState();
					return Promise.resolve(null);
				}

				if (cmd === 'list_drawing_templates') {
					const type = asString(args.type);
					return Promise.resolve({
						type,
						templates: persisted.templates
							.filter((t) => t.type === type)
							.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
					});
				}

				if (cmd === 'create_drawing_template') {
					const input = args.input as {
						type: DrawingTemplate['type'];
						name: string;
						style: DrawingTemplate['style'];
					};
					const trimmed = input.name.trim();
					const dup = persisted.templates.find(
						(t) => t.type === input.type && t.name.toLowerCase() === trimmed.toLowerCase()
					);
					if (dup) {
						return Promise.reject(
							makeIpcError(
								'template_name_conflict',
								`A Drawing Template named “${trimmed}” already exists.`
							)
						);
					}
					const now = Date.now();
					const created = {
						id: `mock-tpl-${persisted.nextTemplateId++}`,
						type: input.type,
						name: trimmed,
						revision: 1,
						style: structuredClone(input.style),
						createdAt: now,
						updatedAt: now
					} as DrawingTemplate;
					persisted.templates.push(created);
					savePersistedState();
					return Promise.resolve(created);
				}

				if (cmd === 'rename_drawing_template') {
					const id = asString(args.id);
					const trimmed = asString(args.name).trim();
					const idx = persisted.templates.findIndex((t) => t.id === id);
					if (idx < 0) {
						return Promise.reject(makeIpcError('not_found', 'Drawing Template not found.'));
					}
					const existing = persisted.templates[idx];
					const updated: DrawingTemplate = {
						...existing,
						name: trimmed,
						revision: existing.revision + 1,
						updatedAt: Date.now()
					};
					persisted.templates[idx] = updated;
					savePersistedState();
					return Promise.resolve(updated);
				}

				if (cmd === 'overwrite_drawing_template') {
					const id = asString(args.id);
					const revision = Number(args.revision);
					const idx = persisted.templates.findIndex((t) => t.id === id);
					if (idx < 0) {
						return Promise.reject(makeIpcError('not_found', 'Drawing Template not found.'));
					}
					const existing = persisted.templates[idx];
					if (existing.revision !== revision) {
						return Promise.reject(
							makeIpcError('template_revision_conflict', 'Template revision conflict.')
						);
					}
					const updated = {
						...existing,
						style: structuredClone(args.style as DrawingTemplate['style']),
						revision: existing.revision + 1,
						updatedAt: Date.now()
					} as DrawingTemplate;
					persisted.templates[idx] = updated;
					savePersistedState();
					return Promise.resolve(updated);
				}

				if (cmd === 'delete_drawing_template') {
					const id = asString(args.id);
					const revision = Number(args.revision);
					const idx = persisted.templates.findIndex((t) => t.id === id);
					if (idx < 0) {
						return Promise.reject(makeIpcError('not_found', 'Drawing Template not found.'));
					}
					if (persisted.templates[idx].revision !== revision) {
						return Promise.reject(
							makeIpcError('template_revision_conflict', 'Template revision conflict.')
						);
					}
					persisted.templates.splice(idx, 1);
					savePersistedState();
					return Promise.resolve(null);
				}

				if (cmd === 'get_provider_configuration') {
					return Promise.resolve(structuredClone(persisted.providerConfig));
				}

				if (cmd === 'test_provider_configuration' || cmd === 'apply_provider_configuration') {
					const input = args.input as {
						credentials: { keyId: string; secretKey: string } | null;
						feed: 'delayed_sip' | 'sip' | 'iex';
						paper: boolean;
					};
					if (input.credentials?.keyId === 'PK_BAD_KEY') {
						return Promise.reject(
							makeIpcError(
								'provider_authentication_failed',
								'Alpaca authentication failed. Verify your API key and secret.'
							)
						);
					}
					if (input.feed === 'sip') {
						return Promise.reject(
							makeIpcError(
								'provider_feed_access_denied',
								'Alpaca SIP feed access denied for this account.'
							)
						);
					}
					if (cmd === 'test_provider_configuration') {
						return Promise.resolve({ valid: true });
					}
					persisted.providerConfig = {
						alpaca: { configured: true, feed: input.feed, paper: input.paper }
					};
					savePersistedState();
					return Promise.resolve(structuredClone(persisted.providerConfig));
				}

				if (cmd === 'clear_provider_credentials') {
					persisted.providerConfig = {
						alpaca: {
							configured: false,
							feed: persisted.providerConfig.alpaca.feed,
							paper: persisted.providerConfig.alpaca.paper
						}
					};
					savePersistedState();
					return Promise.resolve(structuredClone(persisted.providerConfig));
				}

				if (cmd === 'subscribe_live') {
					const token = args.subscription as { id: string; generation: number };
					const instrument = asString(args.instrument);
					const timeframe = asString(args.timeframe);
					const channelId = extractChannelId(args.onEvent);
					const sub = {
						token,
						instrument,
						timeframe,
						channelId,
						nextMessageIndex: 0,
						ackedSequences: []
					};
					liveSubscriptions.push(sub);
					const initialStatus = instrument.startsWith('KRAKEN:')
						? 'live'
						: persisted.providerConfig.alpaca.feed === 'delayed_sip'
							? 'delayed'
							: 'live';
					queueMicrotask(() => {
						emitToChannel(sub, 1, [{ kind: 'status', status: initialStatus }]);
					});
					return Promise.resolve({ subscription: token });
				}

				if (cmd === 'ack_live') {
					const token = args.subscription as { id: string; generation: number };
					const seq = Number(args.sequence);
					const sub = liveSubscriptions.find((s) => s.token.id === token.id);
					if (sub) sub.ackedSequences.push(seq);
					return Promise.resolve({ state: 'active' });
				}

				if (cmd === 'unsubscribe_live') {
					const token = args.subscription as { id: string; generation: number };
					unsubscribedTokens.push(token);
					return Promise.resolve(null);
				}

				if (cmd === 'prepare_shutdown') {
					prepareShutdownCalls += 1;
					if (prepareShutdownMode === 'timeout_then_ready' && prepareShutdownCalls === 1) {
						return Promise.resolve({
							state: 'blocked',
							reason: 'timeout',
							message: 'Pending writes did not finish within five seconds.'
						});
					}
					if (prepareShutdownMode === 'write_failure_then_ready' && prepareShutdownCalls === 1) {
						return Promise.resolve({
							state: 'blocked',
							reason: 'write_failure',
							message: 'Local storage write failed.'
						});
					}
					return Promise.resolve({ state: 'ready' });
				}

				return Promise.reject(makeIpcError('internal', `Unhandled mock IPC command: ${cmd}`));
			}

			const w = window as unknown as Record<string, unknown>;
			w.isTauri = true;
			w.__TAURI_INTERNALS__ = {
				metadata: {
					currentWindow: { label: 'main' },
					currentWebview: { label: 'main', windowLabel: 'main' }
				},
				transformCallback(callback: (payload: unknown) => void, once = false) {
					const id = nextCallbackId++;
					callbacks.set(id, (payload) => {
						if (once) callbacks.delete(id);
						callback(payload);
					});
					return id;
				},
				unregisterCallback(id: number) {
					callbacks.delete(id);
				},
				invoke: mockInvoke
			};
			w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
				unregisterListener(event: string, eventId: number) {
					eventListeners.get(event)?.delete(eventId);
				}
			};
			w.__MOCK_TAURI__ = {
				finishHistory() {
					if (!finishHistory) throw new Error('No archive job');
					finishHistory();
				},
				pushLiveFrame(sequence: number, records: unknown[]) {
					const active = liveSubscriptions.at(-1);
					if (!active) throw new Error('No active live subscription');
					emitToChannel(active, sequence, records);
				},
				getLiveState() {
					return {
						subscriptions: liveSubscriptions.map((s) => ({
							token: s.token,
							instrument: s.instrument,
							timeframe: s.timeframe,
							ackedSequences: [...s.ackedSequences]
						})),
						unsubscribedCount: unsubscribedTokens.length,
						loadCandlesCalls
					};
				},
				setNextCandlesResult(params: { closeOverride?: number; stale?: boolean }) {
					nextCandlesCloseOverride = params.closeOverride;
					nextCandlesStale = params.stale ?? false;
				},
				setPrepareShutdownMode(mode: 'ready' | 'timeout_then_ready' | 'write_failure_then_ready') {
					prepareShutdownMode = mode;
					prepareShutdownCalls = 0;
				},
				triggerWindowClose() {
					const listeners = eventListeners.get('tauri://close-requested');
					if (!listeners || listeners.size === 0) {
						throw new Error('No close-requested listener registered');
					}
					for (const handlerId of listeners.values()) {
						callbacks.get(handlerId)?.({
							event: 'tauri://close-requested',
							id: handlerId,
							payload: null
						});
					}
				},
				isWindowDestroyed() {
					return windowDestroyed;
				},
				getTimestamps() {
					return { currentHourOpenSec, currentDayOpenSec, currentMonthOpenSec };
				}
			};
		},
		{ opts: options, defaultPrefs: defaultPreferences }
	);
}
