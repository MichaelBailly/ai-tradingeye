# Timestamp-Anchored Generic Drawings

**Drawings** (starting with **Rectangles**) are stored in a single generic SQLite `drawings` table (`id`, `pair`, `type`, `points` JSON, `style` JSON, `created_at`, `updated_at`) and anchored by UTC Unix timestamp and price rather than **Candle** slot index or active **Timeframe**. Although the **Time Scale** is slot-based, storing UTC timestamps allows every **Drawing** to remain visible across all **Timeframes** of its **Pair**, project into future slots past the **Forming Candle** using the active **Timeframe**'s candle duration, and clamp to a small minimum rendered width when both horizontal anchors collapse into the same higher-**Timeframe** **Candle**.

## Considered Options

- **Slot-index anchoring (per Timeframe)**: Rejected because switching **Timeframes** would either hide **Drawings** or require lossy re-indexing whenever new historical or live **Candles** are loaded.
- **Per-shape SQLite tables (e.g. `rectangles`)**: Rejected because additional **Drawing** types are planned; a single `drawings` table with discriminated schema validation for `points` and `style` avoids schema churn and duplicated CRUD endpoints.

## Consequences

- Horizontal pointer placement and resizing snap to **Candle** slot timestamps (including projected future slots to the right of the **Forming Candle**), while vertical coordinates remain free-floating prices.
- **Price Scale** `Auto` mode continues fitting strictly to visible **Candles** so off-range **Drawings** never compress price action.
