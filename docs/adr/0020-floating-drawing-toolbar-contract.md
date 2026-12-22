# Enforce the floating Drawing toolbar contract in CI

Drawing-specific toolbars previously chose different representations for the same action. We accept a smaller set of extension points so each Drawing inherits the same controls and keyboard, pointer and layout behavior. A shared component alone still lets a new Drawing bypass it.

## Adding a Drawing

- Name the adapter `<Name>FloatingToolbar.svelte`. Render `FloatingDrawingToolbar` once at the root. It owns positioning, scrolling and the Settings, Lock and Delete actions.
- Use `ToolbarAction` with a text label for specialized actions. Its prop types make text and icons mutually exclusive. Group property editors under `ToolbarProperty`. New editor types require an explicit change to the ESLint allowlist and its tests.
- Add a fixture for the new entry in `DRAWING_TYPES`. The Chromium contract runs against the chart for every registered type, including narrow layouts, lock states, accessible names and action geometry.

## Scope and trade-offs

The reusable controls are available throughout the app. ESLint restricts only the floating Drawing adapters and shared container. Its Svelte syntax checks rely on the filename convention and cannot establish the meaning of arbitrary dynamic labels. The rendered tests complement them by checking the actual toolbar exposed by each Drawing. Both run in `bun run verify` in CI. Changes to other toolbar families can adopt these primitives independently.
