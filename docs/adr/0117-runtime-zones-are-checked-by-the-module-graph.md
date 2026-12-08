# Runtime zones are checked by the module graph

## Context

ZotLit code loads in runtimes that give different capabilities: a Web Worker gives none, an Obsidian Mobile renderer gives the DOM and the `obsidian` module, the desktop Worker gives Node, and the desktop renderer gives all of them with Electron. A file is correct when its import closure, and the globals and members that the closure uses, need only what its runtime gives.

Lint kept this rule with lists of module names: a host module pattern in the shared configuration and layer lists in each layered package's configuration. A name pattern blocked a host-free module whose name ended in `obsidian`, and the correction let a real Obsidian module through. The lists read direct imports only, and a new host-bound module was unguarded until a person added its name.

The plugin layers are a line: host-free, Obsidian, desktop. Code that needs Node and no Obsidian has no place on a line, so the Worker's query job sat in a desktop layer. ZotLit loads on Obsidian Mobile, so the Mobile runtimes have real roots.

## Decision

- **Four zones, each a set of capabilities.** Worker (none), host-free (DOM), Obsidian (DOM and `obsidian`), desktop (all). A zone reaches a zone whose capabilities it includes. "Host-free" keeps its meaning: it names no host module and may use the DOM. Only the Worker zone is free of the DOM.
- **A module states its zone one time.** A layer folder (`core`, `obsidian`, `desktop`, `worker`) states it for a layered package. The `zotlit.layer` field of the manifest states it for a package without layer folders, and the `zotlit.layers` field maps other layer folders of one package, such as the Zotero reads package's `contract` and `client`, to their zones. Test support is a test file, a `__fixtures__` folder or file, a `__mocks__` folder, or a package whose `zotlit.layer` is `test-support`. For a file, a test-support path comes first, then a package's `zotlit.layers` entry for its `src/` folder, then the shared layer folder, then the package's `zotlit.layer`. Each workspace file that a zone program reaches has a zone or is test support, and reach to a workspace file without a zone is a violation. A package-level zone is the zone of the files that plugin code loads from that package. A Node tool folder of the package that no zone program reaches is outside the check. A package whose plugin-loaded files and Node tool files sit in the same folder moves the plugin-loaded files into a layer folder. A file above its package's zone moves to a folder that states its zone. The platform modules (`obsidian`, Electron, the Electron remote module, and `@effect/platform-node`, which needs Node) are the only name list, and the runtime table holds it.
- **The runtime check follows resolved imports.** A file of a zone that the checked zone cannot reach, a test-support file or a platform module is a violation, and the explanation gives the import chain. Type-only imports and module augmentations count as reach. A second call (`checkRoot`) checks the closure of each built root in `BUILT_ROOTS` (the Mobile body, `floor.ts`, `below-floor.ts`) against its zone. A root closure can include test-support files, and it fails on reach to a higher zone or to a platform module that the zone lacks.
- **A desktop-only capability is a service.** A member of the Obsidian API that exists only on desktop, such as the vault path on disk, is a service tag that only a desktop Layer supplies. The Mobile host provides typed stand-in Layers in `apps/obsidian/src/obsidian/mobile/stand-ins.ts` (an inert Layer, an adapter over an Obsidian API, or a notice that the action needs the desktop app); that stand-in list is the record of what Mobile lacks.

## Considered Options

- **One package for each layer.** Nine packages become 27, and it gives no zone for Node without Obsidian.
- **The bundle check alone.** It reads the real module graph of each root, but it reports after a build and covers only code that a root reaches.
- **A value-edge graph from a parser and a resolver.** It would let type-only imports pass.
