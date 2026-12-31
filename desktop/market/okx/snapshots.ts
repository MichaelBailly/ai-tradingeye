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
	function newer(next: Candle, prior: Candle) {
		return (
			next.openTime > prior.openTime ||
			(next.openTime === prior.openTime &&
				!prior.isClosed &&
				(next.isClosed || next.volume > prior.volume))
		);
	}
	function save(instrument: string, timeframe: Timeframe, candle: Candle) {
		const prior = latest(instrument, timeframe);
		if (!prior || newer(candle, prior))
			write.run(region, instrument, timeframe, JSON.stringify(candle));
	}
	function restore(instrument: string, timeframe: Timeframe, candles: Candle[]) {
		const saved = latest(instrument, timeframe);
		if (!saved) return;
		const last = candles.at(-1);
		if (!last || saved.openTime > last.openTime) candles.push(saved);
		else if (newer(saved, last)) candles[candles.length - 1] = saved;
		else if (newer(last, saved)) save(instrument, timeframe, last);
	}
	return { save, restore };
}
