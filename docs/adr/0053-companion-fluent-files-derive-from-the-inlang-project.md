# Companion Fluent files derive from the inlang project

The Companion localizes through Zotero's Fluent runtime, whose surfaces
(`data-l10n-id`, `MenuManager` `l10nID`, `document.l10n`) take FTL message IDs
and nothing else. The handwritten `apps/zotero/locale/*.ftl` files were the one
copy source outside `project.inlang/`. We keep Fluent as the runtime and make
FTL a build output: Companion copy is authored under a nested `zotero` object
in `messages/{locale}.json`, and the Companion build compiles it into
`locale/{locale}/zotlit.ftl` of the staged add-on (`dist/addon/`, or `dist-dev/addon/` for a development build) from the same message data the Obsidian
compiler produces.

## Considered Options

- **Run the Obsidian interpreter inside the Companion** — XUL and the
  preferences pane take IDs, not strings.
- **Keep handwritten FTL** — a second authoring source, invisible to the docs
  site and the inlang editor.
- **A shared `inlang-fluent` package** — one consumer; a module in the
  Companion's build scripts is the whole need.

## Consequences

- `@zotlit/obsidian-i18n/compiler` exposes its message-data step (project load,
  bundle compilation, reports) apart from facade and pack emission; the
  Obsidian build excludes `zotero.`, the Companion build selects it.
- The Obsidian compiler takes `includeMessages`, a list of bundle IDs that
  enter the facade and every Language Pack despite the `zotero.` exclusion,
  exported under their literal string name (`m["zotero.prefs_notify_enable.label"]()`)
  since a dotted ID is no identifier. Inlang messages cannot reference another
  bundle, so an Obsidian string that quotes a Companion label takes it as an
  input at the call site; the live-updates settings descriptions are the first
  users.
