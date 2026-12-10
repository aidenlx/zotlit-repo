# @zotlit/plugin-shell

A host (`apps/obsidian`) gives the shell a list of features and a host declaration; the shell derives the Layer graph, the settings definition, the setting tab and the registrations from them.

## Layout

- `src/obsidian/` — Obsidian, no Node:
  - `entry.ts` — `shellEntry(body, when, linkActions)`, the plugin class Obsidian loads: it imports no Effect and no feature code, fills the APIs of `body.floor` (`floor.ts`), and starts the body that `body.load` gives inside `onload` (`"onload"`) or once the layout is ready (`"layout-ready"`). When the start waits for the layout, it registers the body's `linkActions` in `onload` and holds each link until the start has finished, then hands it to the body's handler. The `linkActions` the entry gets are the list that `shellStart` type-checks.
  - `protocol.ts` — the registration of every feature's `obsidian://` handlers. The checks every link shares (parsing, source id, database ready, item) and the shared outcomes and notices live in `@zotlit/plugin-services/obsidian/protocol/`.

## A feature

A feature package exports a Node-free value from `src/obsidian/feature.ts`, made with `defineFeature`, and a desktop value from `src/desktop/feature.ts`, made with `extendFeature(obsidianValue, parts)`. Each value holds the parts whose code is in its layer. A host lists one value per feature: the desktop host the desktop value, a Node-free host the Obsidian value. `extendFeature` puts the base's parts first, concatenates a slot both fill, merges the handles (`handlesOf(base)` reads the extended feature's handles) and the menus, and throws on a setting entry both give. A feature's parts:

- `services` — one `serviceGroup(name, { provides, requires }, layer)` per layer. `requires` lists every tag the layer reads that the shell base does not give; a read you leave out fails the type check, and the error names it under `"~unlisted"`.
- `registrations` — layers that provide nothing: commands, CLI handlers, notices.
- `settings` — the settings slices the feature owns.
- `settingTab` — `entries` (pages or top-level items by id), `slots` (rows for a slot another feature's page holds), `rebuild` streams, and `controls` codecs.
- `protocol` — `obsidian://` handlers, one `protocolHandler(action, handle)` per action (`linkHandler(link, handle)` for a Public URI Link of `@zotlit/protocol`), owned by the feature the action acts on; `action` is a literal type, which the host's link actions are checked against. A handler shows its own notice and returns its outcome; it may read the registration's `Scope.Scope` for work that outlives its run.
- `handles` — the values the debug surface and the End-to-end Run read. Another feature's start-up hook reads them through `ctx.handlesOf(feature)`.
- `onload` — registers what is not a layer yet (views, editor suggests, ribbon icons), and answers the feature's file menu and folder menu segments by id.

A cross-feature port is a tag: the reading feature owns the tag and lists it in `requires`; the feature that can fill it provides a group for it. The host declaration fails to type-check while any port is left open, and its error lists each one under `missingServices`.

## The order things start

- Service groups build in the topological order of their tags (`core/graph.ts`), with ties in host feature order and declaration order. `serviceOrder(features)` prints it.
- Registrations, handles and start-up hooks run in host feature order, and in declaration order inside each feature.
- The file menu, the folder menu and the setting tab follow the host's lists, not feature order.
- The body of a `"layout-ready"` host (desktop ZotLit) starts once Obsidian's layout is ready on a start of the app, and inside `onload` when the plugin is turned on while the app runs. The body of an `"onload"` host (the Reader) starts inside `onload`. A link that starts Obsidian waits in the entry of a `"layout-ready"` host until the body has started, and then runs.

## Settings registry

A host checks its composed settings against the registry of its own program (`Equals<ComposedSettings<typeof features>, Settings>`), so a slice of a feature the host does not compose fails the check when its module enters the host's program.
