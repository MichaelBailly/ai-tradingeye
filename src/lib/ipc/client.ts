import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
import type { Drawing, DrawingType } from '#lib/types/drawings.ts';
import type {
	CreateDrawingTemplateInput,
	DrawingStyleByType,
	DrawingTemplate
} from '#lib/types/drawingTemplates.ts';
import { providerOwnsInstrument } from '#lib/types/market.ts';
import type { MarketSelection, MarketDataTransport } from '#lib/market/session.ts';
import {
	IPC_ERROR_CODES,
	type DesktopCommands,
	type IpcError,
	type IpcErrorCode,
	type DesktopInvoke,
	type DesktopPreferences,
	type ProviderConfiguration,
	type ProviderConfigurationInput,
	type TestProviderConfigurationResult
} from './types.ts';
export const electronInvoke: DesktopInvoke = (command, args) =>
	window.desktop.invoke(command, args);
const IPC_ERROR_CODE_SET = new Set<string>(IPC_ERROR_CODES);

export class DesktopIpcError extends Error implements IpcError {
	readonly code: IpcErrorCode;

	constructor(code: IpcErrorCode, message: string) {
		super(message);
		this.name = 'DesktopIpcError';
		this.code = code;
	}
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isIpcError(value: unknown): value is IpcError {
	if (!isRecord(value)) return false;
	return (
		typeof value.code === 'string' &&
		IPC_ERROR_CODE_SET.has(value.code) &&
		typeof value.message === 'string'
	);
}

export function normalizeIpcError(error: unknown): IpcError {
	if (isIpcError(error)) {
		return {
			code: error.code,
			message: error.message
		};
	}

	if (error instanceof Error && error.message.trim().length > 0) {
		return {
			code: 'internal',
			message: error.message
		};
	}

	if (typeof error === 'string' && error.trim().length > 0) {
		return {
			code: 'internal',
			message: error
		};
	}

	return {
		code: 'internal',
		message: 'Unexpected desktop IPC error.'
	};
}

function toDesktopIpcError(error: unknown): DesktopIpcError {
	const normalized = normalizeIpcError(error);
	return new DesktopIpcError(normalized.code, normalized.message);
}

export async function invokeDesktopCommand<K extends keyof DesktopCommands>(
	command: K,
	args: DesktopCommands[K]['args'],
	invokeFn: DesktopInvoke = electronInvoke
): Promise<DesktopCommands[K]['result']> {
	try {
		return await invokeFn(command, args);
	} catch (error) {
		throw toDesktopIpcError(error);
	}
}

function bindInvoke(invoke: DesktopInvoke) {
	return <K extends keyof DesktopCommands>(command: K, args: DesktopCommands[K]['args']) =>
		invokeDesktopCommand(command, args, invoke);
}

export function createIpcDrawingPersistence(
	invoke: DesktopInvoke = electronInvoke
): DrawingPersistence & { load(instrument: string): Promise<Drawing[]> } {
	const call = bindInvoke(invoke);
	return {
		load: async (instrument) => (await call('list_drawings', { instrument })).drawings,
		create: (input) => call('create_drawing', { input }),
		update: (id, input) => call('update_drawing', { id, input }),
		delete: async (id) => {
			await call('delete_drawing', { id });
		}
	};
}
export function createIpcDrawingTemplateCollection(
	invoke: DesktopInvoke = electronInvoke
): DrawingTemplateCollection {
	const call = bindInvoke(invoke);
	// The collection preserves Drawing type across mutations. IPC returns the full discriminated union.
	return {
		list: async <T extends DrawingType>(type: T) =>
			(await call('list_drawing_templates', { type })).templates as DrawingTemplate<T>[],
		create: async <T extends DrawingType>(type: T, name: string, style: DrawingStyleByType[T]) =>
			(await call('create_drawing_template', {
				input: { type, name, style } as CreateDrawingTemplateInput
			})) as DrawingTemplate<T>,
		rename: async <T extends DrawingType>(template: DrawingTemplate<T>, name: string) =>
			(await call('rename_drawing_template', { id: template.id, name })) as DrawingTemplate<T>,
		overwrite: async <T extends DrawingType>(
			template: DrawingTemplate<T>,
			style: DrawingStyleByType[T]
		) =>
			(await call('overwrite_drawing_template', {
				id: template.id,
				revision: template.revision,
				style
			})) as DrawingTemplate<T>,
		delete: async (target) => {
			await call('delete_drawing_template', { id: target.id, revision: target.revision });
		}
	};
}
export function createIpcMarketData(invoke: DesktopInvoke = electronInvoke): MarketDataTransport {
	const call = bindInvoke(invoke);
	async function history(
		command: 'load_candles' | 'backfill_history',
		selection: MarketSelection,
		signal: AbortSignal
	) {
		const jobId = crypto.randomUUID();
		const cancel = () => {
			void call('cancel_history', { jobId }).catch(() => {});
		};
		signal.throwIfAborted();
		signal.addEventListener('abort', cancel, { once: true });
		try {
			return await call(command, { ...selection, jobId });
		} finally {
			signal.removeEventListener('abort', cancel);
		}
	}
	return {
		loadCandles: (selection, signal) =>
			providerOwnsInstrument('okx', selection.instrument)
				? history('load_candles', selection, signal)
				: call('load_candles', selection),
		listInstruments: (_signal, provider) => call('list_instruments', { provider }),
		backfillHistory: (selection, signal) => history('backfill_history', selection, signal)
	};
}
export interface ProviderSettingsClient {
	setOkxRegion(region: ProviderConfiguration['okxRegion']): Promise<ProviderConfiguration>;
	getConfiguration(): Promise<ProviderConfiguration>;
	testConfiguration(input: ProviderConfigurationInput): Promise<TestProviderConfigurationResult>;
	applyConfiguration(input: ProviderConfigurationInput): Promise<ProviderConfiguration>;
	clearCredentials(): Promise<ProviderConfiguration>;
}
export function createIpcProviderSettings(
	invoke: DesktopInvoke = electronInvoke
): ProviderSettingsClient {
	const call = bindInvoke(invoke);
	return {
		setOkxRegion: (region) => call('set_okx_region', { region }),
		getConfiguration: () => call('get_provider_configuration', {}),
		testConfiguration: (input) => call('test_provider_configuration', { input }),
		applyConfiguration: (input) => call('apply_provider_configuration', { input }),
		clearCredentials: () => call('clear_provider_credentials', {})
	};
}
export const loadPreferences = (invoke: DesktopInvoke = electronInvoke) =>
	invokeDesktopCommand('load_preferences', {}, invoke);
export async function savePreferences(
	preferences: DesktopPreferences,
	invoke: DesktopInvoke = electronInvoke
): Promise<void> {
	await invokeDesktopCommand('save_preferences', { preferences }, invoke);
}
export const prepareShutdown = (invoke: DesktopInvoke = electronInvoke) =>
	invokeDesktopCommand('prepare_shutdown', {}, invoke);
export function createDesktopClient(invoke: DesktopInvoke = electronInvoke) {
	return {
		drawings: createIpcDrawingPersistence(invoke),
		drawingTemplates: createIpcDrawingTemplateCollection(invoke),
		market: createIpcMarketData(invoke),
		providerSettings: createIpcProviderSettings(invoke),
		loadPreferences: () => loadPreferences(invoke),
		savePreferences: (preferences: DesktopPreferences) => savePreferences(preferences, invoke),
		prepareShutdown: () => prepareShutdown(invoke)
	};
}
