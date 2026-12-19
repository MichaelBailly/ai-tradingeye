# Independent, Database-Backed Drawing Templates

> Electron amendment: The domain behavior below remains relevant; historical hosting and transport descriptions are superseded. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

**Drawing Templates** are saved in the application database so browsers accessing the same installation share the collection, rather than tying deliberately saved settings to one browser as last-used Drawing defaults are today. Applying a template copies its complete type-specific settings into a **Drawing**, preserving its anchors and retaining no ongoing link, so overwriting or deleting the template cannot change previously styled Drawings.

## Considered Options

- **Browser-local templates**: Rejected because named templates should remain available across browsers accessing the same installation.
- **Live links from Drawings to templates**: Rejected because editing a reusable set of settings should not restyle existing Drawings implicitly.

## Consequences

- Templates are saved from and applied to existing Drawings through their settings dialogs. There is no template selection before placing a Drawing.
- Applying a template immediately updates the Drawing and its type's browser-local last-used defaults through the usual style-editing behavior. Later Drawing edits do not change a saved template; overwriting is explicit.
- Names are unique within each Drawing type, ignoring capitalization and surrounding whitespace. A name collision is an error, never an implicit overwrite.
- The first version supports user-created templates for Rectangles and Fibonacci Retracements, starting with an empty collection. Their settings dialogs support saving, applying, renaming, explicitly overwriting, and deleting templates; overwrite and delete require confirmation. Built-in templates and import/export are deferred.
- The collection refreshes when a Drawing's settings dialog opens and after template management actions. An already-open dialog retains its loaded templates; the first version does not synchronize changes live between browsers.
- Overwrite and delete operations must detect changes to the target template since it was loaded. A stale operation is rejected and asks the user to refresh before retrying, so an outdated dialog cannot silently overwrite or delete a newer version.

## Desktop port amendment

Template copy independence, names and revision rules remain. The local desktop database replaces shared-browser persistence; Rust-managed configuration replaces browser-local last-used defaults. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.
