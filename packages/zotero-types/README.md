# @zotlit/zotero-types

Generated TypeScript shapes of the pinned Zotero schema, the hand-written
Zotero key grammar, date predicate and Web API record shapes that every package
shares:

- `./keys` (`src/keys.ts`) — the item key and the Indexed Key: `isItemKey`,
  `formatIndexedKey`, `parseIndexedKey`, `isIndexedKey`.
- `./uri` (`src/uri.ts`) — the `zotero://select` and `zotero://open` links that
  need only a key, and `parseAnnotationOpenUri`.
- `./date` (`src/date.ts`) — `isMultipartDate`, the test of
  `Zotero.Date.isMultipart` for a stored multipart date value.
- `./vocabulary` (`src/vocabulary.ts`, generated) — the item types, fields,
  base-field mappings, creator types and date fields of the schema, without
  its labels and CSL maps. Regenerate with
  `pnpm --filter @zotlit/zotero-types generate:vocabulary`.
- `./web-api` (`src/web-api.ts`) — the JSON shapes of the Zotero Web API v3
  objects that a read-only client stores.

These modules import no other workspace package, so `@zotlit/db`,
`@zotlit/protocol` and both apps read them without a database layer.

- Source input: `schema.json` of
  [`zotero/zotero-schema`](https://github.com/zotero/zotero-schema), from the
  package `@zotlit/zotero-data`.
- Generated output: `src/fields.ts`, committed to the repo.
- Regenerate with `pnpm --filter @zotlit/zotero-types generate:fields`.
- Do not add runtime dependencies or imports to `src/fields.ts`; it must stay pure shape-only TypeScript.

## Schema Bump

1. Give `zotero-data` the new commit of `zotero/zotero-schema`, publish it and
   install it: `node packages/scripts/scripts/pack-upstream.ts --help`.
2. Run `pnpm exec turbo run generate:fields generate:item-types generate:field-labels generate:csl generate:vocabulary --filter=@zotlit/zotero-types`.
3. Run `pnpm lint:files packages/zotero-types`.
4. Run the tests of `@zotlit/db`. They compare `itemToCsl()` with the CSL-JSON of
   Zotero's test data, and fail when the test data does not cover each regular
   item type of the schema. Then give `zotero-data` commits of `zotero/zotero`
   and `zotero/utilities` that do.
