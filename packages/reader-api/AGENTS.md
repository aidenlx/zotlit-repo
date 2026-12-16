# @zotlit/reader-api

The interop contract between ZotLit Reader (the provider) and a plugin that extends its PDF view (the client, ZotLit).

## Boundary

The contract crosses between two plugins, each with its own Effect and Preact copy. Values that cross are plain: functions, promises, plain objects, DOM nodes and Obsidian objects. A failure is a rejected promise whose error has a `reason` string.

`openSource` shows a `DocumentSource` with no vault file in a view of its own type. An extension's `attach` takes the context of a vault file, and its optional `attachSource` takes the context of a source view (`ReaderSourceContext`: the source's key, name and owner, no file); an extension with no `attachSource` stays off source views.

`openPending` opens a source view before the owner has the file: the view shows a loading state at once and asks the owner's `SourceResolver`, which may report its progress. A view shows a loading state, with a Stop, until its first page is drawn. The Stop goes to the resolver's `stop`, so that the owner ends the tab; with no `stop`, it closes the tab. A view that `openSource` or `openPending` opened goes on reading while its tab is hidden, once no view in front is on its way to its first page, up to what its own first page needs; then it emits `waiting`, and draws that page when the tab is shown. Obsidian makes no view for a hidden tab that it restores, so such a tab reads nothing until it is shown.

A source view is navigable, as a file view is: Obsidian records it in its tab's history with its page, and Back or Forward to it asks the resolver again and opens at that page.

A source with an `owner` comes back after a restart: its view keeps the owner, the owner's name, key and name in its state, and asks the `SourceResolver` that the owner added with `addSourceResolver` for the source again. The view reads the resolver's answer as a source or a refusal: a throw, a rejection or an answer that is no source is a refusal. Of two resolvers of one owner, the last added answers, and its removal gives back the one before. The view also asks again when a read fails with `changed`. A ranged `read` returns a new buffer on each call, because pdf.js takes ownership of it.

In the handshake of `src/connect.ts`, the Reader and the client listen to each other's events on the workspace. A listener that throws on one side does not stop the other side: Obsidian's `Events` calls each listener in turn and throws the error again from a timer.

## Structural types

Each type declares the members that a client reads today, in the shape that `@zotlit/pdf-reader` and the pdf.js fork declare them. A pdf.js member keeps the fork's declared type (`render` takes `canvas`). `RenderTask.onContinue` is `unknown`: a client writes it, pdf.js reads it.

## Versioning

- Major: a member goes or changes meaning, or a name in `READER_CSS_PARTS` is renamed or goes. Minor: a member is added.
- A client asks for the lowest minor it works with, not `READER_API.minor`, and checks `api.minor` before it calls a member added later, so that a Reader one minor behind still connects: the plugin and the Reader are released apart.
- `apiByMajor` maps each supported major to an adapter of the current implementation. It holds N and N-1 for one release after a major change.
- `onRefuse` names the plugin to update: when `supported` holds the client's major, or only majors below it, update ZotLit Reader; when it holds only majors above it, update the client.
