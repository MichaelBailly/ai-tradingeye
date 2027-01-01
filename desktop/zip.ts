import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { RandomAccessReader, fromRandomAccessReaderPromise, type Entry } from 'yauzl';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './database.ts';
import { isRecord } from '#lib/ipc/client.ts';
const article =
	'https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data';
const MB = 1024 * 1024;
function check(value: unknown): asserts value {
	if (!value) throw new Error('Invalid Kraken archive');
}
async function body(response: Response, limit: number) {
	check(response.ok && response.body);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return Buffer.concat(chunks);
			size += value.length;
			check(size <= limit);
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
}
function releases(html: string) {
	const groups = new Map<string, Map<number, string>>();
	for (const [url, key, part] of html.matchAll(
		/(https:\/\/assets\.kraken\.com\/[^"'<>\s\\]*?Kraken_OHLCVT_[^"'<>\s\\]*?\.zip)(?:\.part(\d+))?(?=["'<>\s\\]|$)/g
	)) {
		const group = groups.get(key) ?? new Map<number, string>();
		group.set(Number(part ?? 0), url);
		groups.set(key, group);
		check(groups.size <= 32 && group.size <= 16);
	}
	check(groups.size);
	return [...groups]
		.sort(
			([a], [b]) => Number(b.includes('Full')) - Number(a.includes('Full')) || a.localeCompare(b)
		)
		.map(([, parts]) =>
			Array.from({ length: parts.size }, (_, i) => {
				const url = parts.get(i);
				check(url);
				return url;
			})
		);
}
interface Part {
	url: string;
	size: number;
	validator: string;
	field: string;
}
type Request = (url: string, options?: RequestInit) => Promise<Response>;
class Reader extends RandomAccessReader {
	parts: Part[];
	request: Request;
	size: number;
	cache = { start: 0, data: Buffer.alloc(0) as Buffer };
	constructor(parts: Part[], request: Request) {
		super();
		this.parts = parts;
		this.request = request;
		this.size = parts.reduce((sum, p) => sum + p.size, 0);
	}
	override _readStreamForRange(start: number, end: number) {
		return Readable.from([this.range(start, end)]);
	}
	async range(start: number, end: number) {
		check(start >= 0 && end <= this.size && end - start <= 8 * MB);
		const offset = start - this.cache.start;
		if (offset >= 0 && offset + end - start <= this.cache.data.length)
			return this.cache.data.subarray(offset, offset + end - start);
		// Buffer adjacent directory reads so entry enumeration stays within the request budget.
		const limit = Math.min(this.size, Math.max(end, start + 512 * 1024));
		const chunks: Buffer[] = [];
		let base = 0;
		for (const part of this.parts) {
			const from = Math.max(0, start - base),
				to = Math.min(part.size, limit - base) - 1;
			base += part.size;
			if (to < from) continue;
			const response = await this.request(part.url, {
				headers: { Range: 'bytes=' + from + '-' + to, 'Accept-Encoding': 'identity' }
			});
			if (
				response.status !== 206 ||
				response.headers.get(part.field) !== part.validator ||
				response.headers.get('content-range') !== 'bytes ' + from + '-' + to + '/' + part.size
			) {
				await response.body?.cancel();
				throw new Error('Archive changed or range unavailable');
			}
			const bytes = await body(response, to - from + 1);
			check(bytes.length === to - from + 1);
			chunks.push(bytes);
		}
		this.cache = { start, data: Buffer.concat(chunks) };
		return this.cache.data.subarray(0, end - start);
	}
}
export function dailyRows(text: string, start: number, end: number) {
	const seen = new Set<number>();
	const lines = text.trimEnd().split(/\r?\n/);
	check(lines.length <= 30000);
	return lines.map((line) => {
		check(line.length <= 1024);
		const fields = line.split(',');
		check(fields.length === 7 && fields.every((v) => v.trim()) && /^\d+$/.test(fields[6]));
		const row = fields.map(Number);
		const [time, open, high, low, close, volume] = row;
		check(
			row.every(Number.isFinite) &&
				time >= start &&
				time < end &&
				time % 86400 === 0 &&
				!seen.has(time) &&
				low > 0 &&
				low <= Math.min(open, close) &&
				high >= Math.max(open, close) &&
				volume >= 0
		);
		seen.add(time);
		return row.slice(0, 6);
	});
}
function date(value: unknown) {
	check(typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value));
	const ms = Date.parse(value);
	check(new Date(ms).toISOString().startsWith(value));
	return ms / 1000;
}
export async function importHistory(
	db: DatabaseSync,
	fetcher: typeof fetch,
	signal: AbortSignal,
	instrument: string
) {
	let requests = 0,
		bytes = 0;
	const request: Request = async (url, options) => {
		check(++requests <= 128);
		const range = new Headers(options?.headers).get('range');
		if (range) {
			const [from, to] = range.slice(6).split('-').map(Number);
			bytes += to - from + 1;
			check(bytes <= 32 * MB);
		}
		return fetcher(url, {
			...options,
			signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
			redirect: 'error'
		});
	};
	const state = db.prepare("SELECT * FROM archive_state WHERE key='electron-discovery'").get();
	const html =
		state && Date.now() - Number(state.updated_at) < 86400000
			? String(state.value)
			: (await body(await request(article), 8 * MB)).toString();
	const groups = releases(html);
	signal.throwIfAborted();
	if (state?.value !== html || Number(state.updated_at) <= Date.now() - 86400000)
		db.prepare("INSERT OR REPLACE INTO archive_state VALUES('electron-discovery',?,?)").run(
			Date.now(),
			html
		);
	const symbol = instrument.slice(7);
	const names = new Set(
		[
			symbol,
			symbol
				.split('/')
				.map((a) => (a === 'BTC' ? 'XBT' : a))
				.join('')
		].map((name) => name.replace('/', '') + '_1440.csv')
	);
	const catalog: unknown = JSON.parse(
		(await body(await request('https://api.kraken.com/0/public/AssetPairs'), 8 * MB)).toString()
	);
	check(isRecord(catalog) && isRecord(catalog.result));
	let matches = 0;
	for (const [key, pair] of Object.entries(catalog.result)) {
		if (
			!isRecord(pair) ||
			typeof pair.wsname !== 'string' ||
			(pair.status && pair.status !== 'online') ||
			pair.wsname
				.split('/')
				.map((asset) => (asset === 'XBT' ? 'BTC' : asset))
				.join('/') !== symbol
		)
			continue;
		matches++;
		for (const alias of [key, pair.altname, pair.wsname])
			if (typeof alias === 'string') names.add(alias.replace('/', '') + '_1440.csv');
	}
	check(matches === 1);
	for (const urls of groups) {
		const parts: Part[] = [];
		for (const url of urls) {
			const head = await request(url, { method: 'HEAD' });
			const size = Number(head.headers.get('content-length'));
			const field = head.headers.get('etag')?.startsWith('"') ? 'etag' : 'last-modified';
			const validator = head.headers.get(field);
			check(head.ok && Number.isSafeInteger(size) && size > 0 && validator);
			parts.push({ url, size, validator, field });
		}
		const source = JSON.stringify(parts);
		signal.throwIfAborted();
		if (
			db
				.prepare('SELECT 1 FROM archive_coverage WHERE instrument=? AND source=?')
				.get(instrument, source)
		)
			continue;
		const reader = new Reader(parts, request);
		const zip = await fromRandomAccessReaderPromise(reader, reader.size, { autoClose: false });
		try {
			check(zip.entryCount <= 50000);
			const entries: Entry[] = [];
			let directory = 0;
			for await (const entry of zip.eachEntry()) {
				directory += 46 + entry.fileNameLength + entry.extraFieldLength + entry.fileCommentLength;
				check(directory <= 8 * MB);
				const name = entry.fileName.split('/').at(-1) ?? '';
				if (names.has(name) || name === 'MANIFEST.json') entries.push(entry);
			}
			async function member(manifest: boolean) {
				const selected = entries.filter(
					(entry) => entry.fileName.endsWith('MANIFEST.json') === manifest
				);
				const entry = selected[0];
				check(
					selected.length === 1 &&
						entry.compressedSize <= 4 * MB &&
						entry.uncompressedSize <= 16 * MB
				);
				const stream = await zip.openReadStreamPromise(entry);
				const chunks: Buffer[] = [];
				for await (const chunk of stream) {
					check(Buffer.isBuffer(chunk));
					chunks.push(chunk);
				}
				const data = Buffer.concat(chunks);
				check(crc32(data) === entry.crc32);
				return data.toString();
			}
			const manifest: unknown = JSON.parse(await member(true));
			check(
				isRecord(manifest) &&
					manifest.product === 'ohlcvt' &&
					manifest.schema_version === 1 &&
					manifest.has_header === false &&
					isRecord(manifest.coverage)
			);
			const start = date(manifest.coverage.start),
				end = date(manifest.coverage.end) + 86400;
			check(end > start && end <= Date.now() / 1000);
			const rows = dailyRows(await member(false), start, end);
			signal.throwIfAborted();
			transaction(db, () => {
				const insert = db.prepare(
					"INSERT OR IGNORE INTO candles(instrument,timeframe,open_time,open,high,low,close,volume,is_closed) VALUES(?,'1D',?,?,?,?,?,?,1)"
				);
				for (const row of rows) insert.run(instrument, ...row);
				db.prepare('INSERT OR REPLACE INTO archive_coverage VALUES(?,?,?,?)').run(
					instrument,
					source,
					start,
					end
				);
			});
		} finally {
			zip.close();
		}
	}
}
