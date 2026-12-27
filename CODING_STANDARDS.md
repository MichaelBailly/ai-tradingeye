# CODING_STANDARDS.md

Judgement-based coding and UI conventions for this repository. Read this when creating or editing Svelte components under `src/lib/components/`, and during code review.

Mechanical rules live in tooling rather than here: `eslint.config.js` (including `scripts/floating-toolbar-lint-guard.mjs` and `scripts/drawing-fixture-lint-guard.mjs`), `bun run check`, and `bun run verify`.

## UI Conventions

- **Settings modals**: Compose with `SettingsDialog.svelte` (backdrop dismissal, `Escape`, focus trap via `trapDialogFocus` in `dialogFocus.ts`, chart shortcut/pointer isolation, and standard header/tabs/footer). Reuse `SettingsField.svelte`, `SegmentedControl.svelte`, and `ColorSliderRow.svelte` for form controls.
- **Floating Drawing toolbars**: Follow [ADR-0020](docs/adr/0020-floating-drawing-toolbar-contract.md). Put Drawing-specific controls first in the horizontally scrollable area, using text alone for specialized actions (e.g., Extend Right) and labels with property editors. Keep Settings, Lock, and Delete icon-only with accessible names and tooltips in that order, and keep labels visible rather than hiding or swapping representations to fit.
- **Floating toolbar actions**: Use `ToolbarAction.svelte` for 28 px high buttons, 28 px square icon buttons, 16 px icons, and 4 px gaps. Show current toggle state with an accent background and `aria-pressed`. Show current lock state on the lock icon while naming the next action in its tooltip; disable Lock and explain why when Lock All Drawings applies. Keep Delete neutral until hover or keyboard focus, then show red.
- **Icons**: Reuse `CloseIcon.svelte` and `SettingsGearIcon.svelte` instead of inlining duplicate SVGs.
- **Popovers & menus**: Dismiss on `Escape` and outside `pointerdown` using `<svelte:window onpointerdown={...} onkeydown={...} />` with `rootEl?.contains(event.target)` (see `src/lib/components/IndicatorsMenu.svelte`).
- **Chart shortcut & pointer isolation**: Add `data-suppress-chart-shortcuts="true"` and stop pointer/mouse/wheel propagation on overlays and dialogs so chart pan/zoom and shortcuts do not fire underneath.
- **Theme palette**: Use the existing dark palette (`#131722` canvas/input background, `#1e222d` modal/panel surface, `#2a2e39` dividers/hover, `#363a45` borders, `#d1d4dc` primary text, `#787b86` muted text, `#2962ff` accent, `#ef5350` error).

## Svelte 5 Patterns

- **Writable `$derived` draft reset**: Overridden writable `$derived` form drafts (e.g., `let input = $derived(String(prop))`) only recompute when their tracked prop changes. If a user enters an invalid draft while the prop is already at its default value, calling `onReset()` leaves the prop unchanged—explicitly reassign draft and error state in the reset handler (see `src/lib/components/BollingerSettingsModal.svelte`).

## Svelte MCP (Optional)

When the Svelte MCP server is available in your session, use it for Svelte 5 / SvelteKit documentation and code validation. If it is not configured in your environment (for example, in Codex sessions), skip it and proceed without probing for MCP tools.

- `list-sections`: Discover available Svelte 5 / SvelteKit documentation sections first when researching Svelte topics.
- `get-documentation`: Fetch all relevant sections identified via `list-sections`.
- `svelte-autofixer`: Run on Svelte components you write or edit. Fix all errors, review each distinct suggestion, fix suggestions that identify a problem introduced by the change, and explain why any remaining suggestion requires no change.
- `playground-link`: Only generate on explicit user request, and never for code written into project files.
