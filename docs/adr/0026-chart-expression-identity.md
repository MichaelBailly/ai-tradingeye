# Identify Chart Expressions by resolved calculation structure

Users can enter the same Chart Expression in several ways, and an ambiguous Pair can resolve to different Exchanges. Use the calculation structure with [Exchange-qualified Instruments](0009-multi-provider-instruments-and-alpaca-stocks.md) to identify the expression across edits, Timeframes and restarts. This keeps Drawings attached through cosmetic changes without relying on algebraic equivalence or a changing search catalog.

- Ignore spacing, casing and redundant parentheses. After resolution, `aapl/nvda` and `(NASDAQ:AAPL / NASDAQ:NVDA)` share Drawings.
- Preserve operations, operand order and meaningful grouping. `AAPL * (1 / NVDA)` and `NVDA / AAPL` each own separate Drawings from `AAPL / NVDA`, even when calculation shortcuts apply.
- Restore the resolved expression and Timeframe, including the user's Exchange choices. [OKX Region](0023-okx-region-identity.md) remains outside Instrument identity.
