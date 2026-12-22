# @zotlit/plugin-kernel

The build cannot see a prototype method of a post-floor API (`Floor` in `src/worker/fills.ts`), such as `set.union(other)` or an iterator helper, in a Web Worker root with no `fill`: give the root `fill` before its code calls one.

## Machines

`@zotlit/shared/machine` is the machine module. ZotLit Cloud consumes the same published package.

## Effect entry

`effectEntry` (`scripts/effect-entry.ts`) resolves the public specifiers of Effect to the wrappers in `src/`.
