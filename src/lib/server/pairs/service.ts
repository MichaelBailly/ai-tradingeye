import type { AppDb } from '#lib/server/db/factory.ts';
import { pairs as pairsTable } from '#lib/server/db/schema.ts';
import type { FetchFn } from '#lib/server/kraken/client.ts';
import { fetchKrakenAssetPairs } from '#lib/server/kraken/pairs.ts';
import { rankPairs } from '#lib/pairs/ranking.ts';
import type { Pair, PairsResponse } from '#lib/types/market.ts';

export const PAIR_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export interface PairServiceDeps {
	db: AppDb;
	fetch?: FetchFn;
	now?: () => number;
}

export interface PairService {
	getPairs(): Promise<PairsResponse>;
}

const INSERT_CHUNK_SIZE = 100;

export function createPairService(deps: PairServiceDeps): PairService {
	const { db, fetch: fetchImpl, now = Date.now } = deps;

	async function readCachedPairs(): Promise<{ pairs: Pair[]; syncedAt: number | null }> {
		const rows = await db
			.select({
				id: pairsTable.id,
				displayName: pairsTable.displayName,
				base: pairsTable.base,
				quote: pairsTable.quote,
				wsSymbol: pairsTable.wsSymbol,
				priceDecimals: pairsTable.priceDecimals,
				volumeDecimals: pairsTable.volumeDecimals,
				updatedAt: pairsTable.updatedAt
			})
			.from(pairsTable);

		if (rows.length === 0) {
			return { pairs: [], syncedAt: null };
		}

		let maxUpdatedAt = 0;
		const cached: Pair[] = [];

		for (const row of rows) {
			if (row.updatedAt > maxUpdatedAt) {
				maxUpdatedAt = row.updatedAt;
			}
			cached.push({
				id: row.id,
				displayName: row.displayName,
				base: row.base,
				quote: row.quote,
				wsSymbol: row.wsSymbol,
				priceDecimals: row.priceDecimals,
				volumeDecimals: row.volumeDecimals
			});
		}

		return { pairs: cached, syncedAt: maxUpdatedAt };
	}

	function replaceCachedPairs(freshPairs: Pair[], syncedAt: number): void {
		db.transaction((tx) => {
			tx.delete(pairsTable).run();
			for (let i = 0; i < freshPairs.length; i += INSERT_CHUNK_SIZE) {
				const batch = freshPairs.slice(i, i + INSERT_CHUNK_SIZE);
				tx.insert(pairsTable)
					.values(
						batch.map((p) => ({
							id: p.id,
							displayName: p.displayName,
							base: p.base,
							quote: p.quote,
							wsSymbol: p.wsSymbol,
							priceDecimals: p.priceDecimals,
							volumeDecimals: p.volumeDecimals,
							updatedAt: syncedAt
						}))
					)
					.run();
			}
		});
	}

	return {
		async getPairs(): Promise<PairsResponse> {
			const cached = await readCachedPairs();
			const currentTime = now();

			if (
				cached.pairs.length > 0 &&
				cached.syncedAt !== null &&
				currentTime - cached.syncedAt < PAIR_CATALOG_TTL_MS
			) {
				return {
					pairs: rankPairs(cached.pairs),
					stale: false,
					syncedAt: cached.syncedAt
				};
			}

			try {
				const freshPairs = await fetchKrakenAssetPairs({ fetch: fetchImpl });
				const syncedAt = now();
				replaceCachedPairs(freshPairs, syncedAt);

				return {
					pairs: rankPairs(freshPairs),
					stale: false,
					syncedAt
				};
			} catch (err) {
				if (cached.pairs.length > 0) {
					const message = err instanceof Error ? err.message : 'Unknown upstream error';
					return {
						pairs: rankPairs(cached.pairs),
						stale: true,
						syncedAt: cached.syncedAt,
						error: message
					};
				}
				throw err;
			}
		}
	};
}
