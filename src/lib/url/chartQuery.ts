import {
	DEFAULT_INSTRUMENT,
	DEFAULT_TIMEFRAME,
	formatInstrumentForUrl,
	isTimeframe,
	parseInstrumentId,
	type Timeframe
} from '#lib/types/market.ts';

export { formatInstrumentForUrl };

export interface ChartQueryState {
	instrument: string;
	timeframe: Timeframe;
}

export function parseInstrumentFromUrl(raw: string | null | undefined): string {
	if (!raw) return DEFAULT_INSTRUMENT;
	const parsed = parseInstrumentId(raw);
	return parsed ? parsed.id : DEFAULT_INSTRUMENT;
}

export function parseTimeframeFromUrl(raw: string | null | undefined): Timeframe {
	if (!raw) return DEFAULT_TIMEFRAME;
	const normalized = raw.trim().toUpperCase();
	return isTimeframe(normalized) ? normalized : DEFAULT_TIMEFRAME;
}

export function parseChartQuery(searchParams: URLSearchParams): ChartQueryState {
	return {
		instrument: parseInstrumentFromUrl(searchParams.get('instrument')),
		timeframe: parseTimeframeFromUrl(searchParams.get('tf'))
	};
}

export function buildChartQueryUrl(baseUrl: URL, state: ChartQueryState): string {
	const next = new URL(baseUrl.toString());
	next.searchParams.delete('pair');
	next.searchParams.set('instrument', formatInstrumentForUrl(state.instrument));
	next.searchParams.set('tf', state.timeframe);
	const search = next.search.replace(/%3A/gi, ':');
	return `${next.pathname}${search}${next.hash}`;
}

export async function syncChartUrlInBrowser(
	state: ChartQueryState,
	replaceUrl?: (url: string) => Promise<void> | void
): Promise<string | null> {
	if (typeof window === 'undefined') return null;
	const current = new URL(window.location.href);
	const nextUrl = buildChartQueryUrl(current, state);
	const currentRelative = `${current.pathname}${current.search}${current.hash}`;
	if (nextUrl === currentRelative) return nextUrl;

	if (replaceUrl) {
		try {
			await replaceUrl(nextUrl);
			return nextUrl;
		} catch {
			// Fall back to History API when SvelteKit router is not initialized (e.g. unit tests)
		}
	}

	window.history.replaceState(window.history.state, '', nextUrl);
	return nextUrl;
}
