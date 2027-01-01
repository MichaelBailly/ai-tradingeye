# Match Chart Expression inputs by shared periods

Stocks follow a market calendar and cryptocurrency Pairs trade around the clock. Matching exact timestamps would discard corresponding daily Candles, while carrying prices into later periods would imply activity during closed sessions. A Chart Expression uses only periods for which every constituent Instrument has a Candle.

## Matching periods

Match 1H and 4H Candles by UTC bucket, daily Candles by calendar date, weekly Candles by Monday-based week and monthly Candles by calendar month. Use the Stock's trading date and the Pair's UTC date. The resulting open and close may combine prices observed at different times.

Show the intersection of available history and continue loading older history for each constituent where supported. Compress missing market periods on the Time Scale, but reserve a visible gap for an [undefined calculation](0024-chart-expression-candle-bounds.md) when all inputs exist.

## Live updates

Within a shared period, use the latest available value from each constituent. A daily Bitcoin and Apple ratio continues to update after Apple closes using Apple's close for that day. It closes when all constituent Candles close, and Friday's Apple close never carries into Saturday.

Surface the least reliable applicable feed status and make each constituent's status inspectable. A delayed feed can contribute to a calculation with a visible delay warning. If a constituent becomes unavailable, retain the last successful chart for that expression, mark it stale, identify the unavailable Instrument and suspend new results until complete data returns. Never substitute another Exchange.
