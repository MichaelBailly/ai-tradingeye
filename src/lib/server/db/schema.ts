import {
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';

export const candles = sqliteTable(
	'candles',
	{
		instrument: text('instrument').notNull(),
		timeframe: text('timeframe').notNull(),
		openTime: integer('open_time').notNull(),
		open: real('open').notNull(),
		high: real('high').notNull(),
		low: real('low').notNull(),
		close: real('close').notNull(),
		volume: real('volume').notNull(),
		isClosed: integer('is_closed', { mode: 'boolean' }).notNull().default(true)
	},
	(table) => [primaryKey({ columns: [table.instrument, table.timeframe, table.openTime] })]
);

export const instruments = sqliteTable('instruments', {
	id: text('id').primaryKey(),
	provider: text('provider').notNull(),
	assetClass: text('asset_class').notNull(),
	exchange: text('exchange').notNull(),
	symbol: text('symbol').notNull(),
	displayName: text('display_name').notNull(),
	base: text('base'),
	quote: text('quote'),
	wireSymbol: text('wire_symbol').notNull(),
	priceDecimals: integer('price_decimals').notNull(),
	volumeDecimals: integer('volume_decimals').notNull(),
	updatedAt: integer('updated_at').notNull()
});

export const drawings = sqliteTable(
	'drawings',
	{
		id: text('id').primaryKey(),
		instrument: text('instrument').notNull(),
		type: text('type').notNull(),
		points: text('points').notNull(),
		style: text('style').notNull(),
		createdAt: integer('created_at').notNull(),
		updatedAt: integer('updated_at').notNull()
	},
	(table) => [index('idx_drawings_instrument_created').on(table.instrument, table.createdAt)]
);

export const drawingTemplates = sqliteTable(
	'drawing_templates',
	{
		id: text('id').primaryKey(),
		type: text('type').notNull(),
		name: text('name').notNull(),
		normalizedName: text('normalized_name').notNull(),
		style: text('style').notNull(),
		createdAt: integer('created_at').notNull(),
		updatedAt: integer('updated_at').notNull(),
		revision: integer('revision').notNull().default(1)
	},
	(table) => [uniqueIndex('idx_drawing_templates_type_name').on(table.type, table.normalizedName)]
);
