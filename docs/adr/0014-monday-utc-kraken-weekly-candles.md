# Monday UTC Kraken Weekly Candles

Kraken **Pair** weekly **Candles** cover Monday 00:00 UTC through the following Monday. Kraken’s native weekly feed uses Thursday boundaries, so both historical and live weekly Candles are aggregated from daily Candles, following the existing monthly rollup approach. This supersedes native Kraken weekly sourcing in [ADR-0002](0002-kraken-only-data-and-monthly-rollup.md); Alpaca’s market-calendar boundaries remain unchanged.

Changing only a timestamp would misrepresent which trades contributed to a Candle. Daily aggregation preserves the Monday opening price, weekly extremes, final closing price, and summed volume, and gives labels and the closing countdown the same boundary.

Kraken’s 720-Candle REST cap consequently limits initial weekly history to roughly two years, growing as daily history accumulates in SQLite. A leading partial week is omitted when history starts after Monday. Legacy native weekly cache rows are discarded; they cannot be converted into Monday weeks without their constituent daily data. Drawings retain their original UTC timestamp anchors.
