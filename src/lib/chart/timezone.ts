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
