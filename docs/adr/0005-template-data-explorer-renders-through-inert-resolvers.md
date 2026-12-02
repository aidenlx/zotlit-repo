# Template Data Explorer renders through inert resolvers

One template link helper queues vault writes on its first invocation: an annotation's excerpt-image link queues an attachment copy. A child-note link imports nothing; it links to the Imported Note or to Zotero ([ADR 0079](0079-the-literature-note-body-is-the-users-and-rendering-has-no-side-effects.md)). The Template Data Explorer therefore never builds its context with the live resolvers — it supplies display-only implementations of the same resolver interfaces (`NoteResolvers`/`AnnotationResolvers`): side-effect-free helpers evaluate to their real rendered output, except that the Literature Note path and link are `null` while no note exists, and the import-queueing excerpt-image helper resolves to its existing target when already imported and to a labeled inert placeholder otherwise, minting and queueing nothing. Browsing must be side-effect-free; the rejected alternatives were calling the live helpers (browsing an item would silently import files into the vault) and showing opaque function nodes (hides link resolution, the most useful information the explorer offers a template author).

Tag the substitute for a side-effecting helper with the reason the
Explorer shows. A missing excerpt image that the live path would import
stays a placeholder. Use the real file-link signature in the test
adapter. The fixture walks enumerable properties and calls zero-argument
helpers, tracking visited objects because an Annotation can refer to
its parent Item. This checks the same data access the display performs.
[Inert resolvers](../../packages/notes/src/core/template/inert-resolvers.ts) · [Resolver tests](../../packages/notes/src/core/template/inert-resolvers.test.ts)

The native Template Data loader resolves the Indexed Key and builds
the data graph without write side effects. The Obsidian adapter supplies
services to the inert resolver core. Built-in Annotation examples
carry serialized roots and descriptors together for the same renderer.
