import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const candles = sqliteTable(
	'candles',
	{
		pair: text('pair').notNull(),
		timeframe: text('timeframe').notNull(),
		openTime: integer('open_time').notNull(),
		open: real('open').notNull(),
		high: real('high').notNull(),
		low: real('low').notNull(),
		close: real('close').notNull(),
		volume: real('volume').notNull(),
		isClosed: integer('is_closed', { mode: 'boolean' }).notNull().default(true)
	},
	(table) => [primaryKey({ columns: [table.pair, table.timeframe, table.openTime] })]
);

export const pairs = sqliteTable('pairs', {
	id: text('id').primaryKey(),
	displayName: text('display_name').notNull(),
	base: text('base').notNull(),
	quote: text('quote').notNull(),
	wsSymbol: text('ws_symbol').notNull(),
	priceDecimals: integer('price_decimals').notNull(),
	volumeDecimals: integer('volume_decimals').notNull(),
	updatedAt: integer('updated_at').notNull()
});
