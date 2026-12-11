# @zotlit/reader-api

The interop contract between ZotLit Reader (the provider) and a plugin that extends its PDF view (the client, ZotLit).

## Boundary

The contract crosses between two plugins, each with its own Effect and Preact copy. Values that cross are plain: functions, promises, plain objects, DOM nodes and Obsidian objects. A failure is a rejected promise whose error has a `reason` string.

`openSource` shows a `DocumentSource` with no vault file in a view of its own type. An extension's `attach` takes the context of a vault file, and its optional `attachSource` takes the context of a source view (`ReaderSourceContext`: the source's key, name and owner, no file); an extension with no `attachSource` stays off source views.

A source with an `owner` comes back after a restart: its view keeps the owner, the owner's name, key and name in its state, and asks the `SourceResolver` that the owner added with `addSourceResolver` for the source again. The view reads the resolver's answer as a source or a refusal: a throw, a rejection or an answer that is no source is a refusal. Of two resolvers of one owner, the last added answers, and its removal gives back the one before. The view also asks again when a read fails with `changed`. A ranged `read` returns a new buffer on each call, because pdf.js takes ownership of it.

## Structural types

Each type declares the members that a client reads today, in the shape that `@zotlit/pdf-reader` and the pdf.js fork declare them, so the Reader's own objects conform with no cast. A pdf.js member keeps the fork's declared type (`render` takes `canvas`). `RenderTask.onContinue` is `unknown`: a client writes it, pdf.js reads it.

## The handshake

1. The Reader calls `answerConnect(workspace, apiByMajor)` at load. It listens for `CONNECT_EVENT`, then triggers `READY_EVENT` once.
2. The client calls `connectReader(workspace, { client, major, minor }, handlers)`. It listens for `READY_EVENT`, then triggers `CONNECT_EVENT` with a `ConnectRequest`, and again on each `READY_EVENT`.
3. The Reader answers in the same call: `accept(api)` with the entry of `apiByMajor` for the request's major, else `refuse({ supported, readerVersion })`. Before a refusal it calls the `onRefuse(request)` option of `answerConnect`, so the Reader can log the request it refused.
4. The client calls `onAccept(api)` when `api.api.major` is its major and `api.api.minor` is at least its minor. Else it calls `onRefuse`, with `supported: [api.api.major]` for a minor that is too low. No answer when the trigger returns calls `onAbsent`.

A listener that throws does not stop the other side: Obsidian's `Events` calls each listener in turn and throws the error again from a timer.

## Versioning

- Major: a member goes or changes meaning, or a name in `READER_CSS_PARTS` is renamed or goes. Minor: a member is added.
- `READER_API` in `src/index.ts` owns the current version.
- `apiByMajor` maps each supported major to an adapter of the current implementation. It holds N and N-1 for one release after a major change.
- `onRefuse` names the plugin to update: when `supported` holds the client's major, or only majors below it, update ZotLit Reader; when it holds only majors above it, update the client.
