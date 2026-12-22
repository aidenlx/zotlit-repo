# @zotlit/query-views

## Query Job lifecycle

When changing CLI decoding, Worker execution, cancellation or result publication, read the [adapter reference](README.md). It names the owners of run, encode and deliver, the cancel rule, and the lifetime of the database borrow and staging file.

## Tests

`obsidian/query-view/mixed-query.bench.ts` reads a local Zotero database.
