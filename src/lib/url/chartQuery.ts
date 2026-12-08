import {
	DEFAULT_PAIR,
	DEFAULT_TIMEFRAME,
	isTimeframe,
	normalizePairParam,
	type Timeframe
} from '#lib/types/market.ts';

const VALID_PAIR_PATTERN = /^[A-Z0-9]+\/[A-Z0-9]+$/;

export interface ChartQueryState {
	pair: string;
	timeframe: Timeframe;
}

export function formatPairForUrl(pair: string): string {
	return normalizePairParam(pair).replace('/', '-');
}

export function parsePairFromUrl(raw: string | null | undefined): string {
	if (!raw) return DEFAULT_PAIR;
	const normalized = normalizePairParam(raw);
	if (!VALID_PAIR_PATTERN.test(normalized)) {
		return DEFAULT_PAIR;
	}
	return normalized;
}

export function parseTimeframeFromUrl(raw: string | null | undefined): Timeframe {
	if (!raw) return DEFAULT_TIMEFRAME;
	const normalized = raw.trim().toUpperCase();
	return isTimeframe(normalized) ? normalized : DEFAULT_TIMEFRAME;
}

export function parseChartQuery(searchParams: URLSearchParams): ChartQueryState {
	return {
		pair: parsePairFromUrl(searchParams.get('pair')),
		timeframe: parseTimeframeFromUrl(searchParams.get('tf'))
	};
}

export function buildChartQueryUrl(baseUrl: URL, state: ChartQueryState): string {
	const next = new URL(baseUrl.toString());
	next.searchParams.set('pair', formatPairForUrl(state.pair));
	next.searchParams.set('tf', state.timeframe);
	return `${next.pathname}${next.search}${next.hash}`;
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
