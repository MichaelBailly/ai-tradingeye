# Use theoretical bounds for Chart Expression wicks

Source Candles do not record when their highs and lows occurred, so we cannot recover the observed extremes of a ratio from them. We evaluate Chart Expressions over the source price ranges at the selected Timeframe to preserve historical depth and keep live and historical calculations consistent. Sampling finer Candles would still miss extremes and would limit history, particularly for Kraken whose long-term archive supplies daily Candles.

## Consequences

- Evaluate the open using all source opens and the close using all source closes. Recalculate a Forming Candle when any constituent updates, using the latest available values for the other constituents in that bucket.
- Label highs and lows as theoretical bounds. For positive prices, the upper bound of `A / B` is `A.high / B.low`, even if those prices occurred hours apart. Account for signs when combining ranges.
- Preserve exact results for simple scaling and direct identities such as `A - A` and `A / A` where defined. More complex expressions with repeated Instruments can yield loose bounds.
- Reject division by a constant zero. Leave a visible gap with an explanation when a denominator's range includes zero, even if the underlying prices may never have made the denominator zero.
- Chart Expressions have no traded volume. Price-based Indicators can use their Candles, while volume-dependent Indicators are unavailable.
