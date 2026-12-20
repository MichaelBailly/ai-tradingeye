# Night Drive profiler

Run the acceptance workflow from the repository root on a reference workstation with a working
native display:

```sh
bun run profile:night-drive --output /path/to/night-drive-profile.json
```

For fast environment feedback:

```sh
bun run profile:night-drive:diagnostic --output /tmp/night-drive-diagnostic.json
```

Diagnostic mode rebuilds and runs the same preflight checks, but abbreviates comparisons and skips
the lifecycle/resource soak. It always reports `acceptance.pass: false`; its measurements are
diagnostic setup evidence, not acceptance evidence.

## Stage order

The CLI always applies stage dependencies in this order:

1. **Preflight** rebuilds the renderer and isolated Electron entry, then checks fixture readiness,
   requested and observed DPR, native and document visibility, window and Canvas geometry, reference
   Instrument, Timeframe, Candle population, and source/build provenance.
2. **Comparison** resets the application before normal, static Night Drive and animated Night Drive
   conditions. It saves each completed condition immediately and then evaluates CPU and
   responsiveness budgets.
3. **Lifecycle** checks hidden/paused behavior and repeated Settings changes.
4. **Resource soak** runs the three-minute sample only when comparison and lifecycle gates pass.
5. **Final report** records the overall verdict and durable artifact references.

There is no command-line bypass for dependent stages: failed, invalid, incomplete, or unresolved
gates block the following acceptance stages.

## Reference setup

The default reference uses:

- 1280 x 800 window and DPR 1, with a recorded DPR rounding tolerance of 0.01
- the deterministic dense-provider fixture, `KRAKEN:BTC/USD`, `1D`, and RSI plus Bollinger Bands
- 5-second warm-up and 60-second idle measurement per condition
- 12-second hidden sample, 8 skin cycles, and a 180-second resource soak

CPU is measured as `100%` for one fully utilized logical core. Every application process category
reported by Electron participates in the total; missing, restarted, or newly introduced processes
invalidate process accounting rather than silently contributing zero. Night Drive increments are
evaluated against the normal condition: at most 5 percentage points while static and 10 while
animated.

The p95 frame interval target is 33 ms. Long tasks over 50 ms fail when attributed to decorative
effects and require manual assessment when attribution cannot be established. Hardware-sensitive
acceptance remains a manual reference run even when the automated gates pass.

## Resume

Resume reruns preflight and validates the checkpoint:

```sh
bun run profile:night-drive --resume --output /path/to/night-drive-profile.json
```

The checkpoint is stored next to the report as
`/path/to/night-drive-profile.json.checkpoint.json`. Compatible complete stages are reused, and an
interrupted comparison resumes after its last complete condition. A changed source/build fingerprint,
fixture, configuration, runtime, or reference environment invalidates affected measurements and
reports the reason before measuring them again. Missing and unsupported checkpoint versions fail
with exit code 2.

Reports and checkpoints are versioned and atomically replaced at stage boundaries and after every
completed condition or soak sample. `SIGINT` and `SIGTERM` mark the active stage incomplete and
preserve the last committed evidence while closing Electron and the fixture server.

## Exit codes

| Code | Meaning                                                                                    |
| ---: | ------------------------------------------------------------------------------------------ |
|    0 | Acceptance passed, or diagnostic/setup workflow completed without claiming acceptance      |
|    1 | A CPU, responsiveness, lifecycle, or other acceptance gate failed                          |
|    2 | Invalid setup, missing prerequisite, preflight mismatch, or incompatible resume checkpoint |
|    3 | Interrupted, incomplete, or otherwise not-yet-verifiable run                               |

Machine consumers should read the report's `schemaVersion`, `mode`, `evidence`, `acceptance`, `stages`,
`conditions`, `environment`, `provenance`, `configuration`, and `artifacts`. Durable screenshots use
the output path plus `.normal.png`, `.static.png`, and `.animated.png`.

## Deterministic CLI tests

The test-only `--fixture <path>` input replays deterministic preflight, condition, lifecycle and soak
outcomes without launching Electron. Replay evidence is always marked incomplete for acceptance.
Fixtures exercise CLI exit codes, stage gates, atomic reports, compatible resume, provenance
invalidation and interruption boundaries without introducing hardware-sensitive CI assertions.
