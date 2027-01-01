import type {
	DesktopCommands,
	DesktopHandlers,
	DesktopBridge,
	LiveFrame
} from '../../src/lib/ipc/types.ts';
import type { Page } from '@playwright/test';
import type { DesktopPreferences, ProviderConfiguration } from '../../src/lib/ipc/types.ts';
import {
	cloneDesktopPreferences,
	DEFAULT_DESKTOP_PREFERENCES
} from '../../src/lib/preferences/desktop.ts';
import type {
	CreateDrawingInput,
	Drawing,
	FibonacciRetracementStyle,
	HorizontalLineStyle,
	RayStyle,
	RectangleStyle,
	UpdateDrawingInput
} from '../../src/lib/types/drawings.ts';
import type { Candle, Instrument } from '../../src/lib/types/market.ts';
import type { DrawingTemplate } from '../../src/lib/types/drawingTemplates.ts';

export interface MockDesktopOptions {
	startupMode?: 'ready' | 'storage_failure_then_ready';
	alpacaConfigured?: boolean;
	alpacaFeed?: 'delayed_sip' | 'sip' | 'iex';
	alpacaPaper?: boolean;
	initialInstrument?: string;
	initialTimeframe?: '1H' | '4H' | '1D' | '1W' | '1M';
	preferencesLoadWarning?: string | null;
	initialPrepareShutdownMode?: 'ready' | 'timeout_then_ready' | 'write_failure_then_ready';
	extraInstruments?: Instrument[];
	customSeriesByKey?: Record<string, Candle[]>;
	customBackfillByKey?: Record<string, Candle[]>;
}

interface PersistedMockState {
	preferences: DesktopPreferences;
	providerConfig: ProviderConfiguration;
	drawings: Drawing[];
	templates: DrawingTemplate[];
	nextDrawingId: number;
	nextTemplateId: number;
}

export async function installMockDesktopIpc(
	page: Page,
	options: MockDesktopOptions = {}
): Promise<void> {
	const defaultPreferences = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	if (options.initialInstrument) defaultPreferences.instrument = options.initialInstrument;
	if (options.initialTimeframe) defaultPreferences.timeframe = options.initialTimeframe;

	await page.addInitScript(
		({ opts, defaultPrefs }: { opts: MockDesktopOptions; defaultPrefs: DesktopPreferences }) => {
			const STORAGE_KEY = '__tradingeye_mock_desktop_state_v1__';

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

			function isRectangleStyle(style: Drawing['style']): style is RectangleStyle {
				return 'borderColor' in style;
			}

			function isRayStyle(style: Drawing['style']): style is RayStyle {
				return 'lineStyle' in style && !('showPriceLabel' in style);
			}

			function isHorizontalLineStyle(style: Drawing['style']): style is HorizontalLineStyle {
				return 'showPriceLabel' in style;
			}

			function isFibonacciRetracementStyle(
				style: Drawing['style']
			): style is FibonacciRetracementStyle {
				return 'levels' in style;
			}

			function buildCreatedDrawing(input: CreateDrawingInput, id: string, now: number): Drawing {
				const base = {
					locked: input.locked ?? false,
					id,
					instrument: input.instrument,
					createdAt: now,
					updatedAt: now
				};
				switch (input.type) {
					case 'rectangle':
						return {
							...base,
							type: 'rectangle',
							points: [{ ...input.points[0] }, { ...input.points[1] }],
							style: { ...input.style }
						};
					case 'ray':
						return {
							...base,
							type: 'ray',
							points: [{ ...input.points[0] }, { ...input.points[1] }],
							style: { ...input.style }
						};
					case 'horizontal_line':
						return {
							...base,
							type: 'horizontal_line',
							points: [{ ...input.points[0] }],
							style: { ...input.style }
						};
					case 'fibonacci_retracement':
						return {
							...base,
							type: 'fibonacci_retracement',
							points: [{ ...input.points[0] }, { ...input.points[1] }],
							style: structuredClone(input.style)
						};
				}
			}

			function buildUpdatedDrawing(
				existing: Drawing,
				patch: UpdateDrawingInput,
				now: number
			): Drawing {
				const locked = patch.locked ?? existing.locked;
				switch (existing.type) {
					case 'rectangle':
						return {
							...existing,
							locked,
							points:
								patch.points && patch.points.length === 2
									? [{ ...patch.points[0] }, { ...patch.points[1] }]
									: existing.points,
							style:
								patch.style && isRectangleStyle(patch.style)
									? { ...existing.style, ...patch.style }
									: existing.style,
							updatedAt: now
						};
					case 'ray':
						return {
							...existing,
							locked,
							points:
								patch.points && patch.points.length === 2
									? [{ ...patch.points[0] }, { ...patch.points[1] }]
									: existing.points,
							style:
								patch.style && isRayStyle(patch.style)
									? { ...existing.style, ...patch.style }
									: existing.style,
							updatedAt: now
						};
					case 'horizontal_line':
						return {
							...existing,
							locked,
							points: patch.points ? [{ ...patch.points[0] }] : existing.points,
							style:
								patch.style && isHorizontalLineStyle(patch.style)
									? { ...existing.style, ...patch.style }
									: existing.style,
							updatedAt: now
						};
					case 'fibonacci_retracement':
						return {
							...existing,
							locked,
							points:
								patch.points && patch.points.length === 2
									? [{ ...patch.points[0] }, { ...patch.points[1] }]
									: existing.points,
							style:
								patch.style && isFibonacciRetracementStyle(patch.style)
									? { ...existing.style, ...patch.style }
									: existing.style,
							updatedAt: now
						};
				}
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
						okxRegion: 'global',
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

			const INSTRUMENTS: import('../../src/lib/types/market.ts').Instrument[] = [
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
					id: 'KRAKEN:BTC/USDT',
					provider: 'kraken',
					assetClass: 'crypto',
					exchange: 'KRAKEN',
					symbol: 'BTC/USDT',
					displayName: 'BTC/USDT',
					base: 'BTC',
					quote: 'USDT',
					wireSymbol: 'BTC/USDT',
					priceDecimals: 1,
					volumeDecimals: 8
				},
				{
					id: 'OKX:BTC/USDT',
					provider: 'okx',
					assetClass: 'crypto',
					exchange: 'OKX',
					symbol: 'BTC/USDT',
					displayName: 'BTC/USDT',
					base: 'BTC',
					quote: 'USDT',
					wireSymbol: 'BTC-USDT',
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
					id: 'NASDAQ:NVDA',
					provider: 'alpaca',
					assetClass: 'us_equity',
					exchange: 'NASDAQ',
					symbol: 'NVDA',
					displayName: 'NVIDIA Corporation',
					base: null,
					quote: null,
					wireSymbol: 'NVDA',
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
				},
				...(opts.extraInstruments ?? [])
			];

			function makeSeries(instrument: string, timeframe: string, closeOverride?: number) {
				const basePrice =
					instrument === 'KRAKEN:ETH/USD'
						? 3200
						: instrument === 'KRAKEN:BTC/USDT'
							? 42100
							: instrument === 'OKX:BTC/USDT'
								? 42000
								: instrument === 'NASDAQ:AAPL'
									? 210
									: instrument === 'NASDAQ:NVDA'
										? 105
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

			let close: (() => void) | undefined;
			const frameListeners = new Set<(payload: unknown) => void>();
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
				ackedSequences: number[];
			}> = [];
			const unsubscribedTokens: Array<{ id: string; generation: number }> = [];

			function emitToChannel(
				sub: (typeof liveSubscriptions)[number],
				sequence: number,
				records: unknown[]
			): void {
				for (const listener of [...frameListeners]) {
					listener({ subscription: sub.token, sequence, records });
				}
			}
			const handlers: DesktopHandlers = {
				load_preferences: () => {
					if (opts.startupMode === 'storage_failure_then_ready' && !startupRetried) {
						startupRetried = true;
						return Promise.reject(
							makeIpcError(
								'storage_failure',
								'Local database could not be opened. Existing files were preserved.'
							)
						);
					}

					return Promise.resolve({
						preferences: structuredClone(persisted.preferences),
						warning: opts.preferencesLoadWarning ?? null
					});
				},
				save_preferences: (args) => {
					persisted.preferences = structuredClone(args.preferences);
					savePersistedState();
					return Promise.resolve(null);
				},
				list_instruments: (args) => {
					const q = asString(args.query).trim().toLowerCase();
					const alpacaAvailable = persisted.providerConfig.alpaca.configured;
					const available = INSTRUMENTS.filter(
						(i) => i.provider === 'kraken' || i.provider === 'okx' || alpacaAvailable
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
							okx: { available: true },
							alpaca: alpacaAvailable
								? { available: true }
								: { available: false, reason: 'Configure Alpaca in settings to enable US Stocks' }
						}
					});
				},
				backfill_history: (args) => {
					return new Promise<DesktopCommands['backfill_history']['result']>((resolve) => {
						finishHistory = () => {
							const key = `${asString(args.instrument)}:${asString(args.timeframe)}`;
							const custom = opts.customBackfillByKey?.[key];
							if (custom) {
								resolve({
									instrument: args.instrument,
									timeframe: args.timeframe,
									candles: structuredClone(custom),
									stale: false
								});
								return;
							}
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
				},
				cancel_history: () => {
					finishHistory = null;
					return Promise.resolve(null);
				},
				load_candles: (args) => {
					loadCandlesCalls += 1;
					const instrument = asString(args.instrument, 'KRAKEN:BTC/USD');
					const timeframe = args.timeframe;
					const isStock = !instrument.startsWith('KRAKEN:') && !instrument.startsWith('OKX:');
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
					const customKey = `${instrument}:${timeframe}`;
					const customCandles = opts.customSeriesByKey?.[customKey];
					return Promise.resolve({
						instrument,
						timeframe,
						candles: customCandles
							? structuredClone(customCandles)
							: makeSeries(instrument, timeframe, closeOverride),
						stale,
						error: stale ? 'Upstream temporarily unavailable; showing cached candles.' : undefined
					});
				},
				list_drawings: (args) => {
					const instrument = asString(args.instrument);
					return Promise.resolve({
						instrument,
						drawings: persisted.drawings.filter((d) => d.instrument === instrument)
					});
				},
				create_drawing: (args) => {
					const input = args.input;
					const id = `mock-drawing-${persisted.nextDrawingId++}`;
					const created = buildCreatedDrawing(input, id, Date.now());
					persisted.drawings.push(created);
					savePersistedState();
					return Promise.resolve(created);
				},
				update_drawing: (args) => {
					const id = asString(args.id);
					const patch = args.input;
					const idx = persisted.drawings.findIndex((d) => d.id === id);
					if (idx < 0) return Promise.reject(makeIpcError('not_found', 'Drawing not found.'));
					const updated = buildUpdatedDrawing(persisted.drawings[idx], patch, Date.now());
					persisted.drawings[idx] = updated;
					savePersistedState();
					return Promise.resolve(updated);
				},
				delete_drawing: (args) => {
					const id = asString(args.id);
					persisted.drawings = persisted.drawings.filter((d) => d.id !== id);
					savePersistedState();
					return Promise.resolve(null);
				},
				list_drawing_templates: (args) => {
					const type = args.type;
					return Promise.resolve({
						type,
						templates: persisted.templates
							.filter((t) => t.type === type)
							.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
					});
				},
				create_drawing_template: (args) => {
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
				},
				rename_drawing_template: (args) => {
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
				},
				overwrite_drawing_template: (args) => {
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
						style: structuredClone(args.style),
						revision: existing.revision + 1,
						updatedAt: Date.now()
					} as DrawingTemplate;
					persisted.templates[idx] = updated;
					savePersistedState();
					return Promise.resolve(updated);
				},
				delete_drawing_template: (args) => {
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
				},
				get_provider_configuration: () => {
					return Promise.resolve(structuredClone(persisted.providerConfig));
				},
				test_provider_configuration: (args) => {
					const input = args.input;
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
					return Promise.resolve({ valid: true as const });
				},
				set_okx_region: ({ region }) => {
					persisted.providerConfig.okxRegion = region;
					savePersistedState();
					return structuredClone(persisted.providerConfig);
				},
				apply_provider_configuration: (args) => {
					const input = args.input;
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

					persisted.providerConfig = {
						...persisted.providerConfig,
						alpaca: { configured: true, feed: input.feed, paper: input.paper }
					};
					savePersistedState();
					return Promise.resolve(structuredClone(persisted.providerConfig));
				},
				clear_provider_credentials: () => {
					persisted.providerConfig = {
						...persisted.providerConfig,
						alpaca: {
							configured: false,
							feed: persisted.providerConfig.alpaca.feed,
							paper: persisted.providerConfig.alpaca.paper
						}
					};
					savePersistedState();
					return Promise.resolve(structuredClone(persisted.providerConfig));
				},
				subscribe_live: (args) => {
					const token = args.subscription;
					const instrument = asString(args.instrument);
					const timeframe = asString(args.timeframe);
					const sub = {
						token,
						instrument,
						timeframe,
						ackedSequences: []
					};
					liveSubscriptions.push(sub);
					const initialStatus =
						instrument.startsWith('KRAKEN:') || instrument.startsWith('OKX:')
							? 'live'
							: persisted.providerConfig.alpaca.feed === 'delayed_sip'
								? 'delayed'
								: 'live';
					queueMicrotask(() => {
						emitToChannel(sub, 1, [{ kind: 'status', status: initialStatus }]);
					});
					return Promise.resolve({ subscription: token });
				},
				ack_live: (args) => {
					const token = args.subscription;
					const seq = Number(args.sequence);
					const sub = liveSubscriptions.find((s) => s.token.id === token.id);
					if (sub) sub.ackedSequences.push(seq);
					return Promise.resolve({ state: 'active' });
				},
				unsubscribe_live: (args) => {
					const token = args.subscription;
					unsubscribedTokens.push(token);
					return Promise.resolve(null);
				},
				prepare_shutdown: () => {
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
			};
			async function mockInvoke<K extends keyof DesktopCommands>(
				cmd: K,
				args: DesktopCommands[K]['args']
			): Promise<DesktopCommands[K]['result']> {
				return handlers[cmd](args);
			}

			const w = window as unknown as Record<string, unknown>;
			w.desktop = {
				invoke: mockInvoke,
				onWindowVisibility(fn) {
					fn(true);
					return () => {};
				},
				onFrame(fn: (frame: LiveFrame) => void) {
					const handler = (value: unknown) => fn(value as LiveFrame);
					frameListeners.add(handler);
					return () => {
						frameListeners.delete(handler);
					};
				},
				onClose(fn: typeof close) {
					close = fn;
					return () => {
						close = undefined;
					};
				},
				destroy() {
					windowDestroyed = true;
				}
			} satisfies DesktopBridge;
			w.__MOCK_DESKTOP__ = {
				finishHistory() {
					if (!finishHistory) throw new Error('No archive job');
					finishHistory();
				},
				pushLiveFrame(sequence: number, records: unknown[], instrument?: string) {
					const active = instrument
						? [...liveSubscriptions].reverse().find((s) => s.instrument === instrument)
						: liveSubscriptions.at(-1);
					if (!active) throw new Error('No active live subscription');
					emitToChannel(active, sequence, records);
				},
				getLiveState() {
					const unsubscribedIds = new Set(unsubscribedTokens.map((t) => t.id));
					return {
						subscriptions: liveSubscriptions.map((s) => ({
							token: s.token,
							instrument: s.instrument,
							timeframe: s.timeframe,
							ackedSequences: [...s.ackedSequences]
						})),
						activeSubscriptions: liveSubscriptions
							.filter((s) => !unsubscribedIds.has(s.token.id))
							.map((s) => ({
								token: s.token,
								instrument: s.instrument,
								timeframe: s.timeframe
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
					if (!close) throw new Error('No close listener');
					close();
				},
				isWindowDestroyed() {
					return windowDestroyed;
				},
				getTimestamps() {
					return { currentHourOpenSec, currentDayOpenSec, currentMonthOpenSec };
				},
				getPersistedPreferences() {
					return structuredClone(persisted.preferences);
				}
			};
		},
		{ opts: options, defaultPrefs: defaultPreferences }
	);
}
