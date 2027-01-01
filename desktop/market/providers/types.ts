import type { LiveOhlcUpdate } from '#lib/live/formingCandle.ts';
import type {
	Candle,
	ConnectionStatus,
	DataProvider,
	Exchange,
	Instrument,
	Timeframe
} from '#lib/types/market.ts';

export type ProviderLiveStatus = ConnectionStatus;

export interface ProviderLiveSubscriber {
	onUpdate(updates: LiveOhlcUpdate[]): void;
	onStatusChange(status: ProviderLiveStatus): void;
}

export interface ProviderLiveHub {
	dispose?(): void;
	invalidate?(instrument: string, timeframe: Timeframe): void;
	subscribe(
		instrument: string,
		timeframe: Timeframe,
		subscriber: ProviderLiveSubscriber
	): () => void;
}

export interface ProviderCandleFetchParams {
	instrument: string;
	symbol: string;
	signal?: AbortSignal;
	timeframe: Timeframe;
	since?: number;
}

export interface MarketDataProvider {
	readonly provider: DataProvider;
	readonly exchanges: readonly Exchange[];
	readonly synthesizesMonthlyFromDaily: boolean;
	readonly detectsSplitInvalidation?: boolean;
	ownsInstrument(instrumentId: string): boolean;
	fetchOlder?(
		instrument: string,
		timeframe: Timeframe,
		before: number,
		signal: AbortSignal
	): Promise<Candle[]>;
	fetchCatalog(): Promise<Instrument[]>;
	fetchCandles(params: ProviderCandleFetchParams): Promise<{ candles: Candle[] }>;
	liveHub: ProviderLiveHub;
}

export interface ProviderRegistry {
	listProviders(): MarketDataProvider[];
	getProvider(provider: DataProvider): MarketDataProvider | undefined;
	resolveInstrument(instrumentId: string): MarketDataProvider | undefined;
}
