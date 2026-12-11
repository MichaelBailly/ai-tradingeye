import { expect, it } from 'vitest';
import { parseKrakenWsOhlcMessage } from '#lib/server/kraken/wsProtocol.ts';
it('parses ohlc snapshot and update frames and ignores heartbeat, status, and acks', () => {
	expect(parseKrakenWsOhlcMessage(JSON.stringify({ channel: 'heartbeat' }))).toEqual([]);
	expect(
		parseKrakenWsOhlcMessage(JSON.stringify({ channel: 'status', type: 'update', data: [] }))
	).toEqual([]);
	expect(parseKrakenWsOhlcMessage(JSON.stringify({ method: 'subscribe', success: true }))).toEqual(
		[]
	);
	expect(parseKrakenWsOhlcMessage('not-json')).toEqual([]);

	const frame = {
		channel: 'ohlc',
		type: 'update',
		data: [
			{
				symbol: 'BTC/USD',
				interval: 60,
				interval_begin: '2024-01-01T01:00:00.000000000Z',
				open: 42300.5,
				high: 42500.0,
				low: 42150.2,
				close: 42480.1,
				volume: 15.75
			}
		]
	};

	expect(parseKrakenWsOhlcMessage(JSON.stringify(frame))).toEqual([
		{
			pair: 'BTC/USD',
			intervalMinutes: 60,
			openTime: 1704070800,
			open: 42300.5,
			high: 42500.0,
			low: 42150.2,
			close: 42480.1,
			volume: 15.75
		}
	]);
});
