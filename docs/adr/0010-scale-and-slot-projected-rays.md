# Scale- and Slot-Projected Rays

A **Ray** retains two ordered timestamp-and-price anchors and extends from the first through the second in projected chart coordinates. Its geometry follows the existing Candle-slot **Time Scale** and active linear or logarithmic **Price Scale**, keeping it visually straight through its anchors rather than preserving an elapsed-time or linear-price slope across chart modes.

## Considered Options

- **Elapsed-time slope**: Rejected because the chart spaces Candles by slot, including across market closures, and Ray placement should follow the same horizontal mapping as other Drawings.
- **Fixed linear-price slope**: Rejected because the Ray should remain straight through its anchors on a logarithmic Price Scale too.
- **Artificial separation of collapsed anchors**: Rejected because inventing a visible horizontal distance would invent a direction that the projected anchors do not define.

## Consequences

- Anchor order determines direction, including leftward and vertical Rays. Only the half-line beginning at the origin is rendered and selectable.
- A higher Timeframe can project both timestamps into one Candle slot. Different projected prices produce a vertical Ray; fully coincident projected positions produce only a selectable origin marker until the anchors separate again. Projection never rewrites the saved anchors.
- Identical stored timestamp-and-price anchors are invalid because they define no direction. Zero-length placement is discarded, coordinate edits report an error, and a handle drag ending with identical anchors restores its previous anchors.
- As with other Drawings, Rays do not affect automatic Price Scale fitting.
