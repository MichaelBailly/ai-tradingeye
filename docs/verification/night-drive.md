# Night Drive implementation evidence

Issue: [#169](https://github.com/MichaelBailly/ai-tradingeye/issues/169). Visual reference: `t3/cyberpunk-groove-skin`, latest Night Drive v7 (iteration A).

## Design and performance choices

App Skin is a separate desktop preference. `animateEffects: null` means no explicit choice, so the renderer follows the system reduced-motion preference. The Electron main process normalizes and persists explicit booleans independently. Neither activation nor deactivation writes Chart Appearance or Indicator Appearance. The chart derives effective rendering values while the settings stores retain their original values, thresholds, visibility, parameters and Drawings.

Shared CSS color tokens have the existing palette as fallbacks. Skin tokens change colors without changing layout dimensions or hiding connection/provider controls. The circuit and eye occupy existing footer space, accept no pointer events, and add no panel. Settings Dialog composition, focus, dismissal and chart input isolation remain intact.

The prototype was profiled before adapting it. On this machine, a 12-second Chromium DevTools Performance/Profiler sample at 1440 × 900 measured renderer TaskDuration CPU of 20.22% with motion and 5.04% paused. Sampling was predominantly native/browser work; LayoutDuration fell from 132 ms to 0.15 ms when paused. This reproduced a substantial motion cost, although not the reported 100% saturation. Its continuously animated text shadows, filters and SVG dash offset were not adopted.

An initial Electron implementation with a bounded SVG dash animation still failed the CPU budget: at the desktop's native DPR 1.75, baseline main/renderer/GPU averaged 0.61/1.94/3.27%, and animated skin averaged 2.96/10.45/13.77%. A small visible footprint alone did not make SVG dash animation cheap. It was replaced with a small HTML signal following the circuit coordinates using transform/opacity animation. The circuit advances at a bounded 10 Hz during its four active seconds; the eye uses only a short transform animation, preserving the original 200/640 ms double-beat peaks. Timers sleep between four-second circuit runs every 12 seconds and 960 ms eye runs every eight seconds. The eye timeline samples 24 steps over 960 ms (25 visual updates per second) while preserving the original peak timings; profiling showed that full-frame-rate compositing of even this small element had a measurable CPU cost. Disabling motion, disabling the skin, hiding the document, and unmounting cancel timers and animations. Resume starts a fresh schedule.

The Canvas stays dirty-driven. No decorative animation invalidates it. Wide translucent strokes replace expensive blurred Candle/RSI shadows; Candle halos narrow with available gaps and disappear at very dense zoom. Volume has no glow. Volume gradients are batched by direction; the Bollinger fill follows the reference per-Candle gradient. An eight-strip alternative was measured and rejected because it increased raster work. Both remain viewport-culled. The simpler halo treatment was chosen to preserve readability without broad blur work. Profiling also demonstrated a benefit from caching the static neon plot in one bounded OffscreenCanvas per mounted chart. Countdown, crosshair, and magnet overlays stay dynamic; data/study arrays, mutable geometry, Drawing content/selection/locks, effective appearance, dimensions and DPR invalidate the raster. Disabling the skin or unmounting clears the backing buffer. Initial native-DPR stress measurements reached 33.4 ms p95 with static styling (baseline 16.8 ms), with no observed >50 ms interaction tasks. The reproducible acceptance reference below uses explicit DPR 1; the native-DPR result is retained here as a practical limit, rather than silently omitted.

## Reproduction

Run from the repository root:

```sh
bun run build:frontend
bun run build:test
bun run profile:night-drive --output /tmp/night-drive-profile.json
```

The runner uses the existing isolated Electron entry, real controls, and a deterministic 720-Candle Kraken fixture. Both Indicators and RSI patterns remain enabled. It warms each condition for five seconds, captures at least 60 seconds of stationary idle, then zooms from 10 px Candle slots to approximately 4.72 px slots (about 246 visible slots at this size), then exercises horizontal pan, vertical wheel zoom, and 50 real WebSocket updates separately. A full reload restores the initial Viewport between conditions. The reference window is 1280 × 800 at explicit device pixel ratio 1, set through DevTools device metrics before a full document reload. The native desktop DPR is 1.75; that higher-cost configuration was used in the preliminary investigations above. The runner records process cumulative CPU, browser trace paint footprints, interaction/live frame intervals, hidden/paused traces, repeated toggle resource counters, and a three-minute animated idle soak. CPU percentages are 100% per fully utilized logical core. Raw `rss` values are Electron working-set sizes in KiB. Browser/Tab/GPU/Utility are Electron's process categories; their CPU is reported separately and summed for incremental acceptance. The GPU process includes normal application compositing, rather than attributing all its cost to decoration.

Xvfb has no window manager to acknowledge native minimize. The runner first tries minimize, then uses native `BrowserWindow.hide()` if the document remains visible. Chromium holds `document.hidden` false under the profiler even for a hidden native window, so the isolated preload bridge also delivers native visibility changes and the initial window state. This exercises the real native hidden-window lifecycle without synthetic visibility events or production hooks; native minimize under a window manager remains a platform verification limitation.

## Functional verification

Electron scenarios cover reduced-motion initialization, a retained explicit animation choice, immediate shell and Canvas activation, disabled appearance controls and reset actions, explanatory text, editable RSI parameters and custom thresholds, available Drawing controls, Instrument/Timeframe changes, repeated skin cycles, and exact custom Chart/RSI appearance restoration across a full process restart. Motion tests exercise native hidden-window cancellation, fresh scheduling after restore, repeated toggles, and a complete paused circuit period.

All edited Svelte components were checked with the Svelte MCP autofixer. It reported no errors. Existing controller synchronization effects, initialization assignments, and menu DOM references were retained because they are established lifecycle/interaction integration, unrelated to palette replacement. The effects component's ordinary `Set` stores timeout handles for cleanup; it is deliberately not reactive or used by markup, so `SvelteSet` adds no value.

## Review

### Standards

No documented-standard breaches found. One possible Duplicated Code smell: circuit routes were separately represented as point arrays and SVG path strings. This caused the third animated route to lack a static trace. Fixed by deriving both from the same point arrays.

### Spec

One P3 finding: “Use Night Drive v7 as the visual baseline, including the occasional circuit signals.” Every third signal originally lacked its circuit trace. Fixed with the shared geometry source. No other missing requirements or scope creep found in the inspected implementation.

Standards: 0 hard breaches, 1 judgment-call finding fixed. Spec: 1 minor finding fixed. No remaining findings.

The follow-up review of the performance and native-visibility changes found no additional Standards or Spec issues. Its documentation correction—distinguishing native hidden-window behavior from Chromium document visibility under profiling—has been applied.

## Final checks

- `bun run verify`: formatting, typed lint, TypeScript/Svelte checks, 643 unit tests and 139 Chromium component tests passed.
- `bun run test:client src/lib/components/CandlestickChart.svelte.spec.ts`: all 30 focused tests passed, including Drawing hit-testing, layering, movement, deselection and deletion with both normal appearance and Night Drive.
- `PLAYWRIGHT_PORT=5198 bun run test:e2e`: all 10 UI tests and the complete Electron suite passed, including all three skin scenarios and downstream startup/template/shutdown scenarios.
- Both review axes and the follow-up cache review have no remaining findings. A claimed profiling Viewport drift was withdrawn after verifying that each condition's full page reload constructs a fresh chart controller before the same zoom input.

## Accepted reference measurements

The [profiler guide](night-drive-profiler.md) documents staged preflight, diagnostic, budgets, resume
and exit codes. Raw measurements: [process CPU, frames, traces and soak samples](night-drive-profile.json). Screenshot below uses the native DPR 1.75 and default zoom; the CPU reference uses DPR 1 and the documented dense zoom input.

| Condition               | Main CPU | Renderer CPU | GPU CPU | Utility CPU | Total CPU | Increment over normal | Pan/zoom p95 | Live p95 |
| ----------------------- | -------: | -----------: | ------: | ----------: | --------: | --------------------: | -----------: | -------: |
| Normal                  |    0.84% |        2.09% |   2.15% |       0.02% |     5.10% |                     — |      16.7 ms |  16.8 ms |
| Night Drive, motion off |    0.51% |        1.37% |   1.01% |       0.58% |     3.47% |              -1.62 pp |      16.7 ms |  16.8 ms |
| Night Drive, motion on  |    1.89% |        5.18% |   4.88% |       1.61% |    13.55% |              +8.46 pp |      16.7 ms |  16.8 ms |

Each idle condition ran for at least 60 seconds. Both incremental CPU budgets pass, including Utility processes. No >50 ms interaction tasks were observed. The animated trace records 60 JavaScript animation frames over 60 seconds, matching the existing one-second chart clock rather than a decorative frame loop. Paused and native-hidden 12-second traces contain no Paint events and only the chart clock's 11–12 frame callbacks. Active decoration generates bounded paint/compositing work; quiet intervals retain no decorative JavaScript frame loop.

The 183.9-second soak records six working-set samples. GPU working set stays approximately 199,700–199,800 KiB (about 195 MiB); renderer working set rises by about 5.2 MiB while tracing, and the tracing Utility process grows with the captured trace buffer. These instrumentation-inclusive RSS figures alone do not prove a leak-free heap. DOM nodes stay at 768 throughout the post-toggle soak. A separate untraced 30-cycle probe, using the same real Chart Settings toggle and two explicit browser GCs after each group of ten cycles, confirms a warm-up plateau: 874 nodes initially, then 890 at 10, 20 and 30 cycles; event listeners remain 70 throughout. [Raw probe output](night-drive-memory.txt). The probe keeps the same Settings Dialog open while checking and unchecking Night Drive, waits 500 ms after each group, and reads `Memory.getDOMCounters`; it adds no application hooks.

![Night Drive at native DPR and default zoom](night-drive.png)
