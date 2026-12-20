# Night Drive soft Candle glow

The Candle halo now uses a single shadowed path for the split wicks and body outline,
with a fully opaque 5-pixel luminous stroke, followed by the existing dark interior
and sharp border. This strengthens the bloom compared with the initial faint halo. Blur scales with Candle spacing,
is capped at 18 Canvas shadow units, and is omitted when body width falls below 3 pixels.
Normal Chart Appearance and the dirty-driven raster cache are unchanged.

## Verification

`bun run verify` passed: 654 unit tests and 139 Chromium component tests. Independent
Standards and Spec reviews found no actionable issues. The outdated halo comment was corrected.
`PLAYWRIGHT_PORT=5199 bun run test:e2e` passed all 10 UI tests and the complete Electron suite.

A diagnostic headless Chromium Canvas sample at 1280 × 800, DPR 1, with 240 visible
Candles at 5-pixel spacing measured a median of 70.2 ms and p95 of 98.5 ms for the
new neon full render, versus 2.4 ms and 3.5 ms for normal rendering. Each condition
used 10 warmups and 60 measurements, including a one-pixel readback to flush work.
No Indicators or Drawings were present. Other verification workloads were active;
these are approximate diagnostic timings, not a controlled regression comparison or
an application CPU acceptance result. This exceeds a 33 ms full-redraw budget in this diagnostic sample and is a known
performance risk, rather than accepted native performance. Shadow filtering adds work on pan, zoom and
live-data cache invalidation; cached overlay redraws do not repeat it.

The full `profile:night-drive` acceptance run was attempted but stopped at
`native-and-document-visibility` preflight: native hide fallback succeeded while
`document.hidden` remained false. Its report classified the setup as invalid.
No native CPU, lifecycle, high-DPR or sustained interaction acceptance is claimed.
A reference workstation run remains necessary using the existing profiler guide.
