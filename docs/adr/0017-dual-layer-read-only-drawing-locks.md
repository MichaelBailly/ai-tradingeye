# ADR-0017: Dual-Layer Read-Only Drawing Locks

## Status

Accepted

## Context

Chart navigation can accidentally move or delete carefully placed Drawings. Traders need permanent protection for individual Drawings and temporary protection for the whole chart without losing those individual choices.

## Decision

Persist `Drawing.locked` in SQLite (default false) and `lockAllDrawings` in the existing desktop JSON preferences pipeline (default false). Effective protection is `lockAllDrawings || drawing.locked`. The global toggle never rewrites individual flags.

Effectively locked Drawings remain selectable and inspectable. Their editing controls, handles and deletion are disabled. A drag starting on them transitions into chart panning after four pixels; a click selects on release. Selection outlines remain visible, with no extra canvas icon. Settings Dialogs allow inline unlocking when global protection is off, and saving Drawing Templates remains available.

Creation and copy/paste stay available under global protection. New Drawings and Drawing Copies always start individually unlocked. Individual lock toggles use the existing optimistic serialized save queue, including rollback and error notification on failure.

## Consequences

Locking is an editing policy in the renderer; IPC still supports storing lock changes alongside geometry and style. All renderer mutation entry points must respect effective protection. Templates remain independent style snapshots and never carry lock state or anchors.
