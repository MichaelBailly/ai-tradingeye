# Drawing Copy and Paste

Status: agreed design; implementation is separate.

Implementation issue: [#145](https://github.com/MichaelBailly/ai-tradingeye/issues/145).

## Scope

Copy one selected Rectangle, Ray, or Fibonacci Retracement at a time. A Drawing Copy is independent of its source and reproduces its geometry and complete type-specific settings. It has its own identity and creation/update timestamps.

Paste is restricted to the source Instrument, including across its Timeframes. Multi-selection, cross-Instrument paste, toolbar buttons, system clipboard integration, and undo/redo additions are outside this scope.

## Commands and clipboard

- Ctrl+C snapshots the selected Drawing's anchors, complete settings, type, and source Instrument into an app-local clipboard. Later edits or deletion of the source do not change the snapshot.
- The snapshot remains until another Drawing is copied or the app closes. Copying text elsewhere does not replace it.
- Ctrl+C without a selected Drawing does nothing and retains the snapshot.
- Ctrl+V immediately creates a Drawing Copy and selects it. There is no placement preview or click-to-place step.
- Ctrl+V without a snapshot or on another Instrument does nothing and retains the snapshot. Returning to the source Instrument allows paste again.
- Ignore Drawing copy/paste during dragging, Drawing placement, text editing, and dialogs. Preserve ordinary text clipboard behavior in inputs and dialogs.
- Ctrl+C and Ctrl+V are the only requested command bindings. No additional platform-specific bindings are specified.

## Placement

The first paste offsets the snapshot 20 screen pixels right and 20 pixels down. Consecutive successful pastes use offsets of 40, 60, and so on in both directions. Each offset is measured from the copied snapshot, rather than from the latest pasted Drawing.

Use the current Viewport, Time Scale, and Price Scale to translate the anchors while preserving the Drawing's visible shape, including on a logarithmic Price Scale. Persist the resulting timestamp-and-price anchors. Preserve anchor order and validate all type-specific geometry constraints.

Copying a Drawing resets the next offset to 20 pixels. Panning, zooming, switching Timeframes, and switching Instruments do not reset the count. Only successful pastes advance it.

Paste remains relative to the copied anchors even when the source or resulting Drawing is outside the Viewport. It does not recenter on the current Viewport or pointer.

## Persistence and failure

Create each copy through the normal Drawing creation/persistence path. Pasting does not change the drawing tools' last-used settings.

If the translated anchors are invalid, reject the paste and show an error rather than clamping or distorting the geometry. If saving fails, show an error and remove any unsuccessful provisional copy. In either case, retain the clipboard, paste count, and previous selection.

## Acceptance scenarios

1. Copy each supported Drawing type, paste it, and verify independent identity, complete settings, selection, and the initial offset. Editing either Drawing leaves the other unchanged.
2. Edit or delete the source after copying, then paste: the copy reproduces the captured snapshot.
3. Paste three times: offsets from the snapshot are 20, 40, and 60 pixels. Copy again: the next offset is 20 pixels.
4. Pan, zoom, switch Timeframes, or switch away from and back to the source Instrument: the snapshot and count remain, and placement uses the current chart mapping.
5. Paste on another Instrument or copy without selection: the clipboard and count remain unchanged.
6. Exercise linear and logarithmic Price Scales, all three Drawing types, and offscreen anchors: preserve projected shape and anchor order without recentering.
7. Force invalid translated anchors or a persistence error: report failure, retain the previous selection and count, and permit retry using the retained snapshot.
8. Use shortcuts during a drag, Drawing placement, text editing, or a dialog: no Drawing copy/paste occurs; normal text clipboard operations remain available where appropriate.
9. Paste a Drawing with settings different from the tools' last-used settings: the copy keeps the snapshot settings and the next manually placed Drawing keeps the tool defaults.

## Architectural context

This design builds on timestamp-anchored Drawings ([ADR 0003](../adr/0003-timestamp-anchored-generic-drawings.md)), independent copied settings ([ADR 0005](../adr/0005-independent-database-backed-drawing-templates.md)), and scale/slot projection for Rays ([ADR 0010](../adr/0010-scale-and-slot-projected-rays.md)). No existing ADR is superseded.
