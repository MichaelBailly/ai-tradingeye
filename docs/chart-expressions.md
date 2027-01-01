# Chart Expressions

This guide describes the agreed design for a future feature. A [Chart Expression](../GLOSSARY.md#language) occupies the main chart and has its own Candles and Drawings. It can combine Instruments across Exchanges and Data Providers on any one of the five Timeframes.

## Entering an expression

Open the Instrument switcher by clicking the selection or pressing `Ctrl/Cmd + K` or `/`. Type an expression directly. Autocomplete follows the cursor, supports keyboard navigation and replaces only the operand being edited. Resolve unique matches automatically and ask the user to choose an Exchange for ambiguous matches.

| Input                          | Meaning                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `BTC/USD`                      | Preserve an existing Pair match, including the compact and hyphenated search forms. |
| `AAPL/NVDA`                    | Divide two Stock prices, with or without spaces.                                    |
| `BTCUSD * 3 / 2`               | Scale each price by 1.5.                                                            |
| `BTCUSDT / ETHUSD`             | Divide quoted prices directly, without converting USDT to USD.                      |
| `KRAKEN:BTCUSDT / OKX:BTCUSDT` | Compare the same Pair on two Exchanges.                                             |
| `0.6 * AAPL + 0.4 * BRK.B`     | Combine prices with decimal weights and a dotted Ticker.                            |

Prefer compact Pair names inside expressions. Support `+`, `-`, `*`, `/`, unary negatives, decimal constants and parentheses with standard arithmetic precedence. Require at least one Instrument. Allow up to 512 characters, 16 levels of parentheses and 10 distinct Instruments. Repeated references share one subscription.

Press Enter to chart a valid expression. For invalid input, highlight the offending text, explain the error inline and preserve both the draft and the current chart. Escape cancels editing. Show a compact expression in the header with Exchange qualifiers where needed. Clicking it reopens the fully qualified expression for editing.

Restore the resolved selection and Timeframe on restart. [Expression identity](adr/0026-chart-expression-identity.md) determines which Drawings reappear.

## Reading the chart

- Use [shared market periods](adr/0025-chart-expression-time-alignment.md) and show [theoretical wick bounds](adr/0024-chart-expression-candle-bounds.md) clearly in the chart information. For example, if AAPL trades from 190 to 220 and NVDA from 90 to 120, the ratio's bounds are `190 / 120` and `220 / 90`. Neither extreme is guaranteed to have occurred.
- Preserve full calculation precision. Display about six significant digits, adapting to zoom so small ratios remain distinguishable. Show absolute change for every Candle and percentage change only for positive opens. Otherwise show `—` for the percentage.
- Use a linear Price Scale when displayed values include zero or negative prices. Restore the user's logarithmic preference when compatible. All Drawing tools, including Fibonacci Retracement and Magnet Mode, work at zero and negative prices on a linear scale.
- Calculate price-based Indicators from the expression's Candles. RSI and Bollinger Bands use closing prices. RSI Divergence can use theoretical highs and lows. Restart calculations after mathematically undefined periods and preserve continuity through market closures. Hide volume and disable volume-dependent Indicators.

## Outside the first release

The first release excludes functions, Indicator references, historical offsets, mixed Timeframes, variables, named or saved expression libraries and automatic currency conversion.
