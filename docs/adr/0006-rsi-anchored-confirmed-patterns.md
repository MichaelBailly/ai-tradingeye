# RSI-Anchored, Closed-Candle Pattern Detection

Regular RSI Divergence compares Candle lows or highs at the exact timestamps of confirmed RSI Turning Points, rather than finding and matching independent price turning points. Both Regular RSI Divergence and RSI Failure Swings require closed Candles, accepting detection delay to prevent the Forming Candle from producing temporary patterns. This establishes a common RSI-based interpretation: divergence can occur anywhere on the RSI scale, while failure swings require excursions beyond the configured RSI Thresholds.

Only consecutive confirmed RSI lows or consecutive confirmed RSI highs are compared for Regular RSI Divergence. This keeps comparisons local and avoids generating overlapping alternatives by searching arbitrary older turning points. A configurable maximum RSI Pattern Span limits the duration of an individual pattern while detection still examines all loaded history.

## Consequences

Pattern annotations are derived from loaded Candle data and recalculated when that data or the Indicator Parameters change. Completed patterns remain visible because they are found again by the calculation; they are not saved as separate records or Drawings. Indicator Preferences are remembered independently of those computed results.

Each excursion beyond an RSI Threshold can produce at most one completed RSI Failure Swing in that direction; a fresh excursion is required to begin the next attempt after completion. A pullback touching the relevant threshold cancels an uncompleted attempt. A breakout occurring before the final turning point can be confirmed waits for that confirmation and is discarded if the setup is invalidated meanwhile.
