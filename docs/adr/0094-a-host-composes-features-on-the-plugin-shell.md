# A host composes features on the plugin shell

## Context

After [ADR 0093](0093-the-query-views-and-the-library-view-are-two-layered-packages-and-the-app-is-a-host.md) every feature lives in a package, but `apps/obsidian` still wrote the composition by hand: the Layer graph and its build strata (`services/plugin-layer.ts`), the handles (`services/plugin-runtime.ts`), the plugin class with every view, menu, suggest and ribbon registration (`zt-main.ts`), and the tab shell with its page order (`setting-tab/index.ts`). A feature that added a service changed three or four host files. ZotLit Reader and ZotLit Mobile would each copy all of it.

## Decision

- **A shell package with a Zotero-free base.** `@zotlit/plugin-shell` owns the plugin class (`shellPlugin(host)`), the lifecycle and the interrupted start-up release, the runtime, start-up failure handling, the setting tab shell, and the platform services (`platformBase` in `plugin-shell/src/obsidian/platform-base.ts` for log level, Language Pack notices, and the Advanced page; `platform` extending it with Zotero preferences, connections, and other Zotero services; `desktopPlatform` extending `platform` with desktop capabilities). Its `core/` and `obsidian/` layers read no Node.
- **Two values per feature (Node-free base and desktop extension).** Each feature package exports a Node-free value (`src/obsidian/feature.ts`, `defineFeature`) and a desktop value (`src/desktop/feature.ts`, `extendFeature(base, parts)`): service groups (the tags each layer fills and reads), registrations, settings slices, setting tab entries and slots, rebuild streams, control codecs, protocol handlers, handles, and a start-up hook that answers its menu segments. A host lists one of them. `extendFeature` keeps the base's parts first, concatenates a slot both fill, and merges handles and menus; `handlesOf(base)` reads the extended feature's handles. Chosen over listing two values side by side so the host keeps one entry per feature, `defineHost`'s missing-port check, registration order, and handle lookup see one feature, and a host cannot list the desktop half without its base.
- **Every page and `obsidian://` action has an owner.** A page that shows rows of several features belongs to one of them and holds slots (exporting slot IDs as a constant so fillers read their declaration); the Zotero and Advanced pages belong to the platform (`plugin-shell/src/obsidian/setting-pages/`). Each `obsidian://` action is a `protocolHandler` of the feature it acts on (may read the registration's Scope), with shared checks, outcomes, and notices in `@zotlit/plugin-services/obsidian/protocol/`.
- **Open ports fail the build.** A group that reads a tag it does not list fails to type-check. A host whose features read a tag that none of them fills fails to type-check, and the error names each tag. A cross-feature function becomes a tag that the reading package owns.

## Consequences

- A feature that both ZotLit and ZotLit Reader need goes into a shared package and into each host's feature list; a feature of one plugin reaches the other only through `@zotlit/reader-api`.
