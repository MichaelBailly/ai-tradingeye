# Chart Viewer

A single-chart viewer for cryptocurrency and US equity prices and arithmetic expressions combining them across multiple timeframes.

## Language

**Settings**:
Configurable values that control the application's behavior and presentation, including market-data connections, the chart, **Indicators**, and **Drawings**.
_Avoid_: Options, configuration

**Settings Dialog**:
A dialog for viewing and changing **Settings** for the application, the chart, an **Indicator**, or a **Drawing**.
_Avoid_: Settings modal, settings popup

**Exchange**:
The trading venue for a cryptocurrency **Pair** (e.g., `KRAKEN`, `OKX`) or the primary listing venue for a US **Stock** (e.g., `NASDAQ`, `NYSE`, `ARCA`).
_Avoid_: Data Provider, broker, feed

**Data Provider**:
An upstream market-data source that supplies **Instrument** metadata, historical **Candles**, and live updates (e.g., Kraken, OKX, Alpaca).
_Avoid_: Exchange, venue

**OKX Region**:
The regional market-data service used for OKX (Global, Europe, or US/Australia). A **Pair** can be available in multiple OKX Regions and remains the same **Instrument** across them.
_Avoid_: Exchange, time zone

**Instrument**:
A chartable financial asset on an **Exchange** — either a cryptocurrency **Pair** on a crypto **Exchange** (e.g., `KRAKEN:BTC/USD`) or a **Stock** on a stock **Exchange** (e.g., `NASDAQ:AAPL`).
_Avoid_: Symbol, coin, market, asset

**Chart Expression**:
An arithmetic combination of one or more **Instrument** prices and optional numeric constants, charted as a single series. Each price retains its **Exchange** and quoted currency, with no implicit currency conversion.
_Avoid_: Synthetic Instrument, formula, Indicator

**Pair**:
A spot trading pair quoted as base asset over quote asset on a cryptocurrency **Exchange**. The same assets traded on different **Exchanges** form distinct **Instruments** (e.g., `KRAKEN:BTC/USDT` and `OKX:BTC/USDT`).
_Avoid_: Ticker, coin, instrument, market

**Stock**:
A US equity or ETF traded on US stock markets, identified by its **Ticker** and primary listing **Exchange** (e.g., `NASDAQ:AAPL`, `ARCA:SPY`).
_Avoid_: Pair, coin, security

**Ticker**:
The exchange symbol identifying a **Stock** (e.g., `AAPL`, `BRK.B`, `SPY`).
_Avoid_: Pair, code

**Timeframe**:
The duration represented by each **Candle** (`1H`, `4H`, `1D`, `1W`, or `1M`). Kraken and OKX **Pairs** follow UTC boundaries, with weeks starting Monday at 00:00 UTC and months starting on the first day at 00:00 UTC. **Stock** buckets follow their **Data Provider**’s market calendar.
_Avoid_: Interval, resolution, granularity, period

**Candle**:
A summary of open, high, low and close prices over a single **Timeframe** bucket. An **Instrument** Candle includes traded volume, while a **Chart Expression** Candle has theoretical bounds for its high and low and no volume.
_Avoid_: Bar, kline, candlestick, tick

**Forming Candle**:
The active, unclosed **Candle** whose values update as real-time or delayed prices arrive.
_Avoid_: Live bar, current candle, pending candle

**Viewport**:
The visible slice of **Candle** slots and price range currently framed on the chart.
_Avoid_: Window, camera, visible range

**Price Scale**:
The vertical mapping from price values to screen position, operating in either linear or logarithmic mode and fitted automatically to visible **Candles** or adjusted manually.
_Avoid_: Y-axis, vertical scale

**Time Scale**:
The slot-based horizontal mapping from sequential **Candle** indices—including projected slots before and after loaded **Candles**—to screen position, displaying UTC-aligned timestamps in either local or UTC time.
_Avoid_: X-axis, horizontal axis

**Chart Appearance**:
The remembered visual styling of the chart canvas — background, grid lines, and **Candles** — shared across all **Instruments** and **Timeframes**.
_Avoid_: Chart theme, color scheme, skin

**App Skin**:
A coordinated visual treatment of the application’s controls, **Settings Dialogs**, and chart, including decorative effects. Enabling or disabling an App Skin preserves the underlying **Chart Appearance** and **Indicator Appearance**, **Indicator Parameters**, **Indicator Visibility**, and **Drawings**.
_Avoid_: Chart Appearance, Chart theme

**Drawing**:
A user-created geometric annotation anchored by UTC timestamp and price to an **Instrument** or **Chart Expression**, visible across its **Timeframes**.
_Avoid_: Annotation, overlay, shape, object

**Magnet Mode**:
A **Drawing** aid that captures the nearest visible open, high, low, or close of the **Candle** under the pointer when an anchor is placed or adjusted. Weak snaps only within a proximity threshold, while Strong snaps at any distance.
_Avoid_: Price lock, Candle lock

**Drawing Copy**:
An independent **Drawing** initially reproducing another **Drawing**'s geometry and complete settings, with no ongoing link to its source. Each copy starts with its individual **Drawing Lock** off.
_Avoid_: Drawing Template, linked Drawing, clone

**Drawing Template**:
A named, reusable, complete set of settings for one **Drawing** type, excluding timestamp and price anchors and shared across all **Instruments** and **Timeframes**. Applying it gives an existing **Drawing** an independent copy of those settings.
_Avoid_: Drawing preset, Drawing copy

**Indicator**:
A chart study derived from **Candle** price or volume data for an **Instrument** or **Chart Expression** at a given **Timeframe**, displayed alongside price or in a separate pane.
_Avoid_: Signal, Drawing

**Indicator Parameters**:
The valid calculation inputs currently applied to an **Indicator**, shared across all **Instruments** and **Timeframes**, independently of **Indicator Visibility** or whether preferences can be remembered. These are the latest valid values, excluding invalid input still being edited.
_Avoid_: Draft settings, Indicator Preferences

**Indicator Appearance**:
The visual styling of an **Indicator**, including colors and transparency, independent of its **Indicator Parameters** and **Indicator Visibility**.
_Avoid_: Calculation settings, Indicator Parameters

**Indicator Visibility**:
Whether an **Indicator** is displayed on the chart, independently of its retained **Indicator Parameters** and the visibility of other **Indicators**.
_Avoid_: Indicator activation

**Indicator Preferences**:
The remembered **Indicator Parameters**, **Indicator Appearance**, and **Indicator Visibility** for each **Indicator**, shared across all **Instruments** and **Timeframes**.
_Avoid_: Instrument settings, Pair settings, Timeframe settings

**Relative Strength Index (RSI)**:
A momentum **Indicator** ranging from 0 to 100 that compares smoothed gains and losses in **Candle** closing prices using Wilder’s method.
_Avoid_: Relative strength, Stochastic RSI

**RSI Thresholds**:
The lower and upper boundaries separating oversold, neutral, and overbought readings of the **Relative Strength Index (RSI)**. Readings strictly below the lower boundary are oversold; readings strictly above the upper boundary are overbought.
_Avoid_: Price levels, RSI extremes

**Swing Strength**:
The number of closed **Candles** on each side used to establish a local high or low in the **Relative Strength Index (RSI)**.
_Avoid_: RSI length, Confirmation time

**RSI Turning Point**:
A local high or low in the **Relative Strength Index (RSI)** established from closed **Candles** using the selected **Swing Strength**. Consecutive equal readings at a high or low represent one turning point, anchored to the last such **Candle**.
_Avoid_: Price pivot, Forming swing

**Regular RSI Divergence**:
A disagreement between **Candle** lows or highs and the **Relative Strength Index (RSI)** at matching **RSI Turning Points**: bullish when price makes a lower low while RSI makes a higher low, and bearish when price makes a higher high while RSI makes a lower high.
_Avoid_: Hidden divergence, RSI failure swing

**RSI Failure Swing**:
A **Relative Strength Index (RSI)** pattern independent of price: bullish when RSI leaves oversold territory, holds above the lower boundary of the **RSI Thresholds** on a pullback, then exceeds its intervening high; bearish when RSI leaves overbought territory, holds below the upper boundary on a rebound, then falls below its intervening low.
_Avoid_: Regular RSI Divergence, Price failure swing

**RSI Pattern Span**:
The distance in **Candles** between the endpoints of a **Regular RSI Divergence**, or between the initial **RSI Turning Point** and the breakout completing an **RSI Failure Swing**.
_Avoid_: RSI length, Swing Strength, History depth

**Bollinger Bands**:
A volatility **Indicator** whose middle band is a simple moving average of **Candle** closing prices, with upper and lower bands offset by a multiple of their population standard deviation over the same lookback.
_Avoid_: Bollinger signal, Bollinger Drawing

**RSI Pane**:
A chart region below the price chart that displays the **Relative Strength Index (RSI)** on a 0–100 scale and shares the chart’s **Time Scale**.
_Avoid_: RSI overlay, RSI window

**RSI Pane Height**:
The remembered share of chart height allocated to the **RSI Pane**, shared across all **Instruments** and **Timeframes**. It is a chart layout preference independent of **Indicator Parameters** and **Indicator Visibility**.
_Avoid_: RSI size, RSI length

**Rectangle**:
A two-point **Drawing** defined by opposite price-and-time corners, rendered with configurable border and fill styling.
_Avoid_: Box, zone, range

**Ray**:
A two-point **Drawing** that starts at its first anchor, passes through its second anchor, and extends indefinitely in that direction, remaining straight in the active **Price Scale** mode.
_Avoid_: Line, Trend Line, Segment

**Horizontal Line**:
A single-point **Drawing** anchored at a UTC timestamp and price that spans the full width of the chart at that fixed price level across all **Timeframes** of an **Instrument**.
_Avoid_: Price line, Support line, Resistance line, Horizontal Ray

**Fibonacci Retracement**:
A two-point **Drawing** whose first anchor represents `0` (`0%`) and second anchor represents `1` (`100%`), regardless of drawing direction, with Reverse exchanging those assignments. Its horizontal retracement and extension price levels follow the active **Price Scale** mode.
_Avoid_: Fib, Retracement, Fib Tool

**Fibonacci Level**:
A horizontal price level of a **Fibonacci Retracement**, identified by a numeric ratio and an assigned color. An active level contributes a visible line and a boundary for **Fibonacci Bands**.
_Avoid_: Fib line

**Fibonacci Band**:
The colored region between two adjacent active **Fibonacci Levels** in numeric ratio order, belonging to the level with the lower ratio regardless of drawing direction or Reverse.
_Avoid_: Fib zone

**Drawing Lock**:
A remembered per-**Drawing** read-only state that protects its geometry, settings, and deletion across **Timeframes** and app restarts.
_Avoid_: Position lock, frozen Drawing

**Lock All Drawings**:
A remembered chart-wide read-only overlay across **Instruments** and **Timeframes**. It preserves individual **Drawing Lock** states and still permits creating **Drawings** and **Drawing Copies**.
_Avoid_: Bulk lock, unlock all
