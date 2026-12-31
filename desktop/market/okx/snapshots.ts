import { advancesSnapshot } from '#lib/live/snapshot.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Candle, OkxRegion, Timeframe } from '#lib/types/market.ts';

// A socket snapshot can be ahead of REST. Keep it separate from contiguous historical
// coverage so a live update never moves the starting point for gap repair.
export function createOkxSnapshots(db: DatabaseSync, region: OkxRegion) {
	const read = db.prepare(
		'SELECT snapshot FROM okx_latest WHERE region=? AND instrument=? AND timeframe=?'
	);
	const write = db.prepare(
		'INSERT OR REPLACE INTO okx_latest(region,instrument,timeframe,snapshot) VALUES(?,?,?,?)'
	);
	function latest(instrument: string, timeframe: Timeframe): Candle | undefined {
		const row = read.get(region, instrument, timeframe);
		return row && (JSON.parse(String(row.snapshot)) as Candle);
	}
	function save(instrument: string, timeframe: Timeframe, candle: Candle) {
		const prior = latest(instrument, timeframe);
		if (!prior || advancesSnapshot(candle, prior))
			write.run(region, instrument, timeframe, JSON.stringify(candle));
	}
	function restore(instrument: string, timeframe: Timeframe, candles: Candle[]) {
		const saved = latest(instrument, timeframe);
		if (!saved) return;
		const last = candles.at(-1);
		if (!last || saved.openTime > last.openTime) candles.push(saved);
		else if (advancesSnapshot(saved, last)) candles[candles.length - 1] = saved;
		else if (advancesSnapshot(last, saved)) save(instrument, timeframe, last);
	}
	return { save, restore };
}
