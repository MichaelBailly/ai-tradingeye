import { describe, expect, it } from 'vitest';
import { getAlpacaWsUrl, parseAlpacaWsMessages } from './wsProtocol.ts';

describe('Alpaca WS protocol', () => {
	it('builds the WebSocket stream URL for each supported feed', () => {
		expect(getAlpacaWsUrl('delayed_sip')).toBe('wss://stream.data.alpaca.markets/v2/delayed_sip');
		expect(getAlpacaWsUrl('sip')).toBe('wss://stream.data.alpaca.markets/v2/sip');
		expect(getAlpacaWsUrl('iex')).toBe('wss://stream.data.alpaca.markets/v2/iex');
	});

	it('parses connected, authenticated, subscription, and error control messages', () => {
		const raw = JSON.stringify([
			{ T: 'success', msg: 'connected' },
			{ T: 'success', msg: 'authenticated' },
			{
				T: 'subscription',
				bars: ['AAPL'],
				updatedBars: ['AAPL'],
				dailyBars: ['SPY']
			},
			{ T: 'error', code: 405, msg: 'symbol limit exceeded' }
		]);

		expect(parseAlpacaWsMessages(raw)).toEqual({
			bars: [],
			controls: [
				{ type: 'connected' },
				{ type: 'authenticated' },
				{
					type: 'subscription',
					complete: true,
					bars: ['AAPL'],
					updatedBars: ['AAPL'],
					dailyBars: ['SPY']
				},
				{ type: 'error', code: 405, msg: 'symbol limit exceeded' }
			]
		});
	});

	it('parses minute bars (b), updated bars (u), and daily bars (d) while ignoring malformed entries', () => {
		const raw = JSON.stringify([
			{
				T: 'b',
				S: 'AAPL',
				o: 190.1,
				h: 191.2,
				l: 189.9,
				c: 190.8,
				v: 12000,
				t: '2025-01-21T15:01:00Z'
			},
			{
				T: 'u',
				S: 'AAPL',
				o: 190.1,
				h: 191.5,
				l: 189.9,
				c: 191.0,
				v: 13500,
				t: '2025-01-21T15:01:00Z'
			},
			{
				T: 'd',
				S: 'BRK.B',
				o: 450,
				h: 455,
				l: 448,
				c: 454.25,
				v: 890000,
				t: '2025-01-21T05:00:00Z'
			},
			{ T: 'b', S: 'BAD', o: 'nope', h: 1, l: 1, c: 1, v: 1, t: '2025-01-21T15:02:00Z' },
			{ T: 'b', S: 'BADTIME', o: 1, h: 1, l: 1, c: 1, v: 1, t: 'not-a-date' },
			{ T: 't', S: 'AAPL', p: 191.0 }
		]);

		expect(parseAlpacaWsMessages(raw)).toEqual({
			controls: [],
			bars: [
				{
					kind: 'bar',
					symbol: 'AAPL',
					openTime: Date.UTC(2025, 0, 21, 15, 1, 0) / 1000,
					open: 190.1,
					high: 191.2,
					low: 189.9,
					close: 190.8,
					volume: 12000
				},
				{
					kind: 'updatedBar',
					symbol: 'AAPL',
					openTime: Date.UTC(2025, 0, 21, 15, 1, 0) / 1000,
					open: 190.1,
					high: 191.5,
					low: 189.9,
					close: 191.0,
					volume: 13500
				},
				{
					kind: 'dailyBar',
					symbol: 'BRK.B',
					openTime: Date.UTC(2025, 0, 21, 5, 0, 0) / 1000,
					open: 450,
					high: 455,
					low: 448,
					close: 454.25,
					volume: 890000
				}
			]
		});
	});

	it('returns empty results for non-JSON or non-array payloads', () => {
		expect(parseAlpacaWsMessages('not json')).toEqual({ bars: [], controls: [] });
		expect(parseAlpacaWsMessages('{"T":"success"}')).toEqual({ bars: [], controls: [] });
	});
});
