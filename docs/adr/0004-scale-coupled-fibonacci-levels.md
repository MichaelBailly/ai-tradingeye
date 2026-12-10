# Scale-Coupled Fibonacci Retracement Levels

Intermediate levels of a **Fibonacci Retracement** are computed automatically in the active **Price Scale** mode rather than fixed to linear price interpolation or controlled by a per-**Drawing** toggle. Let `p0` and `p1` denote the prices assigned to ratios `0` and `1`, respectively, after applying Reverse. In `linear` mode, level prices interpolate linearly between those prices (`p0 + (p1 - p0) * r`); in `log` mode, they interpolate in logarithmic price space (`exp(lerp(ln(p0), ln(p1), r))`). This keeps retracement levels visually proportional to price movement regardless of whether the user views a **Pair** on a linear or logarithmic **Price Scale**, without adding another setting to manage.

## Considered Options

- **Always linear price interpolation**: Rejected because linear retracement levels bunch near the top of the range when viewed on a logarithmic **Price Scale**, misrepresenting percentage pullbacks on multi-order-of-magnitude crypto moves.
- **Per-Drawing `logScale` toggle**: Rejected because it adds UI complexity and produces visually uneven levels whenever a **Drawing** is viewed in the opposite **Price Scale** mode.

## Consequences

- Displayed intermediate level prices for a saved **Fibonacci Retracement** change when switching the **Price Scale** between `linear` and `log` modes, while the stored anchor `points` remain unchanged.
- In `linear` mode, extension ratios that compute to a non-positive price (`<= 0`) are skipped during rendering; in `log` mode, all real ratios remain strictly positive.
