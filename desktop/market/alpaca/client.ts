import type { FetchFn } from '../providers/transport.ts';
import type { AlpacaConfig } from './config.ts';

export class AlpacaApiError extends Error {
	readonly status?: number;

	constructor(message: string, options?: { status?: number }) {
		super(message);
		this.name = 'AlpacaApiError';
		this.status = options?.status;
	}
}

export async function fetchAlpacaJson<T>(
	url: string,
	config: Pick<AlpacaConfig, 'apiKeyId' | 'apiSecretKey'>,
	endpointLabel: string,
	fetchImpl: FetchFn = globalThis.fetch
): Promise<T> {
	const response = await fetchImpl(url, {
		redirect: 'error',
		signal: AbortSignal.timeout(20000),
		headers: {
			'APCA-API-KEY-ID': config.apiKeyId,
			'APCA-API-SECRET-KEY': config.apiSecretKey,
			accept: 'application/json'
		}
	});

	if (!response.ok) {
		throw new AlpacaApiError(
			`Alpaca ${endpointLabel} request failed with HTTP ${response.status}`,
			{ status: response.status }
		);
	}

	return (await response.json()) as T;
}
