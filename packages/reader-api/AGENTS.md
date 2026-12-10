# @zotlit/reader-api

The interop contract between ZotLit Reader (the provider) and a plugin that extends its PDF view (the client, ZotLit).

## Versioning

- Major: a member goes or changes meaning, or a name in `READER_CSS_PARTS` is renamed or goes. Minor: a member is added.
- `READER_API` in `src/index.ts` owns the current version.
- `apiByMajor` maps each supported major to an adapter of the current implementation. It holds N and N-1 for one release after a major change.
- `onRefuse` names the plugin to update: when `supported` holds the client's major, or only majors below it, update ZotLit Reader; when it holds only majors above it, update the client.
