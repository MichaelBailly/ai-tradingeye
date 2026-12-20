# Single Owner for Drawing Editing

Drawing state is currently synchronized between Drawing Editing and chart interaction, requiring re-entry guards and bidirectional selection updates. Drawing Editing will exclusively own Drawings, creation and drag previews, selection, the active Drawing tool, Drawing Lock policy, clipboard eligibility, and Drawing Copy offset progression. Chart interaction will submit explicit editing actions and render coherent, read-only snapshots, eliminating independently writable copies of editing state.

Chart interaction retains pointer coordinates, hit testing, drag thresholds, navigation, and coordinate projection. It supplies timestamp-and-price updates to Drawing Editing and a narrow projection operation for copy placement. This keeps editing policy independent of the Viewport while giving previews, committed edits, and persistence one owner. Drawing Editing owns effective lock policy without taking over the existing storage of Lock All Drawings in Settings.

## Considered Options

- **Retain two synchronized owners:** preserves existing interfaces but leaves every mutation responsible for synchronization, re-entry prevention, and notification ordering.
- **Move pointer mechanics and projection into Drawing Editing:** centralizes gestures but couples editing policy and persistence to screen coordinates and chart navigation.
- **Keep preview geometry in chart interaction:** leaves temporary and committed Drawing geometry under different owners, complicating cancellation, lock changes, and persistence handoff.

## Consequences

- Each editing action publishes a coherent snapshot of Drawings, previews, selection, active tool, and effective lock state. Preserve deletion-before-deselection ordering so pending edits are discarded before selection subscribers run. Replacing a temporary ID after persistence succeeds updates selection and active gesture references coherently.
- Preserve optimistic edits, the serialized save queue, rollback, and error notification. Results belonging to a previous Instrument cannot alter the current editing session. Drawing Editing remains separate from market-data orchestration as established in [ADR-0007](0007-market-data-session-boundary.md); workspace coordination requests tool changes through Drawing Editing rather than owning another active-tool value.
- Instrument changes, tool changes, Escape, pointer cancellation, chart detach, and Timeframe changes discard active previews without saving. Enabling effective protection during a drag cancels that gesture. Timeframe changes preserve saved timestamp anchors, as required by [ADR-0003](0003-timestamp-anchored-generic-drawings.md), while preventing a gesture from committing through an outdated projection.
- Preserve [ADR-0017](0017-dual-layer-read-only-drawing-locks.md): locked Drawings remain selectable, a drag beyond four pixels pans, all mutation entry points enforce effective protection, and creation and copy remain available under global protection. New Drawings and Drawing Copies start individually unlocked.
- Drawing Editing owns clipboard eligibility and advances copy offsets only after successful placement. Invalid projection, including on logarithmic Price Scales, rejects placement without consuming an offset; coordinate conversion remains in the chart.
- `CandlestickChart` requires an explicit Drawing Editing dependency. Remove its optional legacy callback persistence fallback and migrate all callers and fixtures. A single Indicator Settings handle replaces individual props and callbacks for Indicator Parameters, Appearance, and Visibility, exposing explicit update/reset methods while retaining validation and persistence in the existing settings module. Indicator ownership remains separate from Drawing Editing.
- Verify editing actions and snapshots directly, with focused chart interaction coverage for projection and gesture routing and component/E2E coverage for integration. Regressions include protection during dragging, failed-save rollback, temporary-ID replacement, Instrument changes during saves, cancelled previews, and logarithmic copy placement. Implementations must pass the repository verification and E2E suites.
- This decision preserves user behavior. Shared Drawing toolbar/dialog chrome and the broader ChartController interface/cycle redesign are separate work.
