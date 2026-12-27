# Single-Anchor Horizontal Lines

A **Horizontal Line** spans the full width of the chart at a single fixed price across all **Timeframes** of an **Instrument**, yet stores a single-element `points` array containing both UTC timestamp and price (`[{ time, price }]`) to preserve the uniform `{ time, price }` anchor contract established in [ADR-0003](0003-timestamp-anchored-generic-drawings.md).

## Considered Options

- **Price-only anchor (`{ price }`)**: Rejected to avoid introducing a second point shape alongside timestamp-anchored **Drawings** and to preserve placement time in storage.
- **Two-point tuple (`[p1, p2]`)**: Rejected because duplicating or fabricating a second anchor adds meaningless coordinates that would have to be kept synchronized on every edit.

## Consequences

- `points` validation and persistence support 1-point **Drawings** (`[DrawingPoint]`) alongside existing 2-point **Drawings** (`[DrawingPoint, DrawingPoint]`).
- The stored timestamp does not affect rendered geometry, stays hidden in the **Settings Dialog** Coordinates form (which edits price only), and remains unchanged when dragging a **Horizontal Line** vertically.
- The selection handle renders centered horizontally in the visible plot rather than at the stored timestamp's X coordinate.
- As with other **Drawings**, **Horizontal Lines** do not affect automatic **Price Scale** fitting.
