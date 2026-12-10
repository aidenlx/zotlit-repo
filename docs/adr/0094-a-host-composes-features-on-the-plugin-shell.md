# A host composes features on the plugin shell

Every feature is a package, but a host that writes its composition by hand changes three or four files for each new service, and ZotLit Reader and mobile ZotLit would each copy that code. `@zotlit/plugin-shell` therefore owns the plugin class and the lifecycle, and derives the Layer graph, the settings and the setting tab from the list of features that a host gives. Each feature has a value without Node and, where it needs one, a desktop value that extends it, and a host lists one of them.

## Considered Options

- **The base value and the desktop value side by side in the host's list**: with `extendFeature`, the host keeps one entry for each feature, the check for open ports, the registration order and the handle lookup see one feature, and a host cannot list the desktop half without its base.

## Consequences

- The base of the shell needs no Zotero, so ZotLit Reader composes it too.
- A function that one feature takes from another is a tag that the reading package owns. The host fails to type-check while no feature fills it.
- Every settings page and every `obsidian://` action has one owner. A page that shows rows of several features belongs to one of them and holds slots for the others; the Zotero and Advanced pages belong to the shell.
- A feature that both ZotLit and ZotLit Reader need goes into a shared package and into the feature list of each host. A feature of one plugin reaches the other only through `@zotlit/reader-api` ([ADR 0098](0098-zotlit-and-zotlit-reader-cooperate-through-a-versioned-workspace-handshake.md)).
- In-bundle callers take explicit dependencies; the `services` property of the plugin is for external scripts and the End-to-end Run.
- The [shell guide](../../packages/plugin-shell/AGENTS.md) holds the parts of a feature and the start order, and [ADR 0117](0117-runtime-zones-are-checked-by-the-module-graph.md) the checks that keep Node out of the mobile host.
