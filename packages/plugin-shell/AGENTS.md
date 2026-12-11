# @zotlit/plugin-shell

## A feature

A feature package exports a Node-free value from `src/obsidian/feature.ts`, made with `defineFeature`, and a desktop value from `src/desktop/feature.ts`, made with `extendFeature(obsidianValue, parts)`. Each value holds the parts whose code is in its layer. A host lists one value per feature: the desktop host the desktop value, a Node-free host the Obsidian value. A feature's parts:

- `services` — one `serviceGroup(name, { provides, requires }, layer)` per layer. `requires` lists every tag the layer reads that the shell base does not give; a read you leave out fails the type check, and the error names it under `"~unlisted"`.
- `protocol` — `obsidian://` handlers, one `protocolHandler(action, handle)` per action (`linkHandler(link, handle)` for a Public URI Link of `@zotlit/protocol`), owned by the feature the action acts on; `action` is a literal type, which the host's link actions are checked against. A handler shows its own notice and returns its outcome; it may read the registration's `Scope.Scope` for work that outlives its run.
- `handles` — the values the debug surface and the End-to-end Run read. Another feature's start-up hook reads them through `ctx.handlesOf(feature)`.
- `onload` — registers what is not a layer yet (views, editor suggests, ribbon icons), and answers the feature's file menu and folder menu segments by id.

A cross-feature port is a tag: the reading feature owns the tag and lists it in `requires`; the feature that can fill it provides a group for it. The host declaration fails to type-check while any port is left open, and its error lists each one under `missingServices`.

## Settings registry

A host checks its composed settings against the registry of its own program (`Equals<ComposedSettings<typeof features>, Settings>`), so a slice of a feature the host does not compose fails the check when its module enters the host's program.
