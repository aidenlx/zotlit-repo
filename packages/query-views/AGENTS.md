# @zotlit/query-views

## Query Job lifecycle

When changing CLI decoding, Worker execution, cancellation or result publication, read the [adapter reference](README.md). It names the owners of run, encode and deliver, the cancel rule, and the lifetime of the database borrow and staging file ([ADR 0121](../../docs/adr/0121-the-window-delivers-a-zotlit-query-answer.md)). The Worker holds no limit and no file.

## Tests

`pnpm bench` runs the Query View benchmarks (`vitest.bench.config.ts`); `obsidian/query-view/mixed-query.bench.ts` reads a local Zotero database.
