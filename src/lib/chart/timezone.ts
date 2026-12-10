import type { Timeframe } from '#lib/types/market.ts';

export type TimezoneMode = 'local' | 'utc';

export const TIMEZONE_STORAGE_KEY = 'ai-tradingeye:timezone';

const MONTH_SHORT = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec'
];

interface DateParts {
	year: number;
	monthIndex: number;
	month: string;
	day: number;
	hours: number;
	minutes: number;
}

function pad2(value: number): string {
	return value < 10 ? `0${value}` : `${value}`;
}

function getDateParts(
	openTimeSeconds: number,
	timezone: TimezoneMode,
	localOffsetMinutes?: number
): DateParts {
	if (timezone === 'utc') {
		const date = new Date(openTimeSeconds * 1000);
		const monthIndex = date.getUTCMonth();
		return {
			year: date.getUTCFullYear(),
			monthIndex,
			month: MONTH_SHORT[monthIndex] ?? 'Jan',
			day: date.getUTCDate(),
			hours: date.getUTCHours(),
			minutes: date.getUTCMinutes()
		};
	}

	if (localOffsetMinutes !== undefined) {
		const shifted = new Date((openTimeSeconds + localOffsetMinutes * 60) * 1000);
		const monthIndex = shifted.getUTCMonth();
		return {
			year: shifted.getUTCFullYear(),
			monthIndex,
			month: MONTH_SHORT[monthIndex] ?? 'Jan',
			day: shifted.getUTCDate(),
			hours: shifted.getUTCHours(),
			minutes: shifted.getUTCMinutes()
		};
	}

	const date = new Date(openTimeSeconds * 1000);
	const monthIndex = date.getMonth();
	return {
		year: date.getFullYear(),
		monthIndex,
		month: MONTH_SHORT[monthIndex] ?? 'Jan',
		day: date.getDate(),
		hours: date.getHours(),
		minutes: date.getMinutes()
	};
}

function isIntradayTimeframe(timeframe?: Timeframe): boolean {
	return timeframe === '1H' || timeframe === '4H';
}

export function formatTimeScaleTick(
	openTimeSeconds: number,
	timezone: TimezoneMode = 'utc',
	timeframe?: Timeframe,
	prevOpenTimeSeconds?: number,
	localOffsetMinutes?: number
): string {
	const parts = getDateParts(openTimeSeconds, timezone, localOffsetMinutes);

	if (prevOpenTimeSeconds !== undefined) {
		const prev = getDateParts(prevOpenTimeSeconds, timezone, localOffsetMinutes);
		if (prev.year !== parts.year) {
			return `${parts.year}`;
		}
		if (prev.monthIndex !== parts.monthIndex) {
			return `${parts.month}`;
		}
		if (isIntradayTimeframe(timeframe) && prev.day === parts.day) {
			return `${pad2(parts.hours)}:${pad2(parts.minutes)}`;
		}
	}

	return `${parts.day} ${parts.month}`;
}

export function formatCrosshairTime(
	openTimeSeconds: number,
	timezone: TimezoneMode = 'local',
	_timeframe?: Timeframe,
	localOffsetMinutes?: number
): string {
	const parts = getDateParts(openTimeSeconds, timezone, localOffsetMinutes);
	const base = `${pad2(parts.day)} ${parts.month} ${parts.year} ${pad2(parts.hours)}:${pad2(parts.minutes)}`;
	return timezone === 'utc' ? `${base} UTC` : base;
}

const INPUT_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

export function formatTimestampForInput(
	unixSeconds: number,
	timezone: TimezoneMode = 'local'
): string {
	const date = new Date(unixSeconds * 1000);
	const year = timezone === 'utc' ? date.getUTCFullYear() : date.getFullYear();
	const month = (timezone === 'utc' ? date.getUTCMonth() : date.getMonth()) + 1;
	const day = timezone === 'utc' ? date.getUTCDate() : date.getDate();
	const hours = timezone === 'utc' ? date.getUTCHours() : date.getHours();
	const minutes = timezone === 'utc' ? date.getUTCMinutes() : date.getMinutes();
	const seconds = timezone === 'utc' ? date.getUTCSeconds() : date.getSeconds();

	const base = `${year}-${pad2(month)}-${pad2(day)} ${pad2(hours)}:${pad2(minutes)}`;
	return seconds === 0 ? base : `${base}:${pad2(seconds)}`;
}

export function parseTimestampFromInput(
	raw: string,
	timezone: TimezoneMode = 'local'
): { ok: true; value: number } | { ok: false; error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: false, error: 'Time is required (YYYY-MM-DD HH:mm).' };
	}

	const match = INPUT_DATETIME_RE.exec(trimmed);
	if (!match) {
		return { ok: false, error: 'Invalid date/time format. Use YYYY-MM-DD HH:mm.' };
	}

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hours = Number(match[4]);
	const minutes = Number(match[5]);
	const seconds = match[6] !== undefined ? Number(match[6]) : 0;

	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > 31 ||
		hours > 23 ||
		minutes > 59 ||
		seconds > 59
	) {
		return { ok: false, error: 'Invalid calendar date or time value.' };
	}

	let date: Date;
	if (timezone === 'utc') {
		date = new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds));
		if (
			date.getUTCFullYear() !== year ||
			date.getUTCMonth() !== month - 1 ||
			date.getUTCDate() !== day ||
			date.getUTCHours() !== hours ||
			date.getUTCMinutes() !== minutes ||
			date.getUTCSeconds() !== seconds
		) {
			return { ok: false, error: 'Invalid calendar date.' };
		}
	} else {
		date = new Date(year, month - 1, day, hours, minutes, seconds);
		if (
			date.getFullYear() !== year ||
			date.getMonth() !== month - 1 ||
			date.getDate() !== day ||
			date.getHours() !== hours ||
			date.getMinutes() !== minutes ||
			date.getSeconds() !== seconds
		) {
			return { ok: false, error: 'Invalid calendar date.' };
		}
	}

	const unixSeconds = Math.floor(date.getTime() / 1000);
	if (!Number.isFinite(unixSeconds) || unixSeconds < 0) {
		return { ok: false, error: 'Date must be on or after 1970-01-01.' };
	}

	return { ok: true, value: unixSeconds };
}

export function loadTimezonePreference(storage?: Pick<Storage, 'getItem'> | null): TimezoneMode {
	const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
	if (!target) return 'local';
	try {
		const raw = target.getItem(TIMEZONE_STORAGE_KEY);
		return raw === 'utc' ? 'utc' : 'local';
	} catch {
		return 'local';
	}
}

export function saveTimezonePreference(
	mode: TimezoneMode,
	storage?: Pick<Storage, 'setItem'> | null
): void {
	const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
	if (!target) return;
	try {
		target.setItem(TIMEZONE_STORAGE_KEY, mode);
	} catch {
		// Ignore storage quota or privacy-mode errors
	}
}
