import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './database.ts';
import { createDrawings } from './drawings.ts';
import { providers, loadPreferences, savePreferences } from './settings.ts';
import { createMarket } from './market/index.ts';
import { createArchive } from './archive.ts';
import { DesktopIpcError, isIpcError } from '#lib/ipc/client.ts';
import {
	WRITE_COMMANDS,
	type DesktopCommands,
	type DesktopHandlers,
	type LiveFrame
} from '#lib/ipc/types.ts';

export interface DesktopBackendOptions {
	database: DatabaseSync | string;
	settingsFile: string;
	sendFrame: (frame: LiveFrame) => void;
	network?: Parameters<typeof createMarket>[3];
	intercept?: <K extends keyof DesktopCommands>(
		command: K,
		args: DesktopCommands[K]['args'],
		run: () => Promise<DesktopCommands[K]['result']>
	) => Promise<DesktopCommands[K]['result']>;
}
export function storageError(error: unknown) {
	return isIpcError(error)
		? new DesktopIpcError(error.code, error.message)
		: new DesktopIpcError(
				'storage_failure',
				'Unable to complete desktop operation. Check local storage.'
			);
}
export function createDesktopBackend(options: DesktopBackendOptions) {
	const db =
		typeof options.database === 'string' ? openDatabase(options.database) : options.database;
	const provider = providers(db, options.network?.fetch ?? fetch);
	const market = createMarket(
		db,
		provider.settings,
		options.sendFrame,
		options.network,
		provider.okxRegion
	);
	const archive = createArchive(db, options.network?.fetch ?? fetch);
	const writes = new Set<Promise<unknown>>();
	const drawing = createDrawings(db);
	const handlers: DesktopHandlers = {
		list_drawings: drawing.listDrawings,
		create_drawing: drawing.createDrawing,
		update_drawing: drawing.updateDrawing,
		delete_drawing: drawing.deleteDrawing,
		list_drawing_templates: drawing.listTemplates,
		create_drawing_template: drawing.createTemplate,
		rename_drawing_template: drawing.renameTemplate,
		overwrite_drawing_template: drawing.overwriteTemplate,
		delete_drawing_template: drawing.deleteTemplate,

		load_preferences: () => loadPreferences(options.settingsFile),
		save_preferences: ({ preferences }) => {
			savePreferences(options.settingsFile, preferences);
			return null;
		},
		prepare_shutdown: async () => {
			while (writes.size) await Promise.all(writes);
			return { state: 'ready' };
		},
		set_okx_region: ({ region }) => {
			if (region !== provider.okxRegion()) {
				provider.setOkxRegion(region);
				market.changeOkxRegion();
			}
			return provider.publicSettings();
		},
		get_provider_configuration: () => provider.publicSettings(),
		test_provider_configuration: async ({ input }) => {
			await provider.apply(input, true);
			return { valid: true };
		},
		apply_provider_configuration: async ({ input }) => {
			await provider.apply(input, false);
			market.reconfigure();
			return provider.publicSettings();
		},
		clear_provider_credentials: () => {
			const result = provider.clear();
			market.reconfigure();
			return result;
		},
		list_instruments: market.listInstruments,
		load_candles: (args) =>
			args.jobId
				? archive.withJob(args.jobId, (signal) => market.loadCandles(args, signal))
				: market.loadCandles(args),
		subscribe_live: market.subscribeLive,
		unsubscribe_live: market.unsubscribeLive,
		ack_live: market.ackLive,
		backfill_history: async (args) => {
			const page = await archive.run(args.jobId, args.instrument, (signal) =>
				market.older(args, signal)
			);
			if (page) return page;
			return market.loadCandles(args);
		},
		cancel_history: ({ jobId }) => {
			archive.cancel(jobId);
			return null;
		}
	};
	async function command<K extends keyof DesktopCommands>(
		cmd: K,
		args: DesktopCommands[K]['args']
	): Promise<DesktopCommands[K]['result']> {
		const run = async () => handlers[cmd](args);
		const task = options.intercept ? options.intercept(cmd, args, run) : run();
		if (WRITE_COMMANDS.has(cmd)) writes.add(task);
		try {
			return await task;
		} catch (error) {
			throw storageError(error);
		} finally {
			writes.delete(task);
		}
	}
	return {
		command,
		reset() {
			archive.reset();
			market.reset();
		},
		close() {
			archive.reset();
			market.dispose();
			db.close();
		}
	};
}
