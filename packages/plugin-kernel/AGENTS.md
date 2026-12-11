# @zotlit/plugin-kernel

The build cannot see a prototype method of a post-floor API (`Floor` in `src/worker/fills.ts`), such as `set.union(other)` or an iterator helper, in a Web Worker root with no `fill`: give the root `fill` before its code calls one.

## Boundary

Code that needs the Obsidian API goes to `@zotlit/obsidian-kit`. Take a host capability as a value or a service tag.

## Machines

`src/worker/machine/` is the machine module. Each modelled flow of the plugin is one machine on it: `Data.TaggedEnum` states and events with the model's names, run by the Effect service of the flow, which runs the effects and only feeds events. ZotLit Cloud keeps the same files, so the module imports only `effect` and its own files, and a change to it goes to both repositories.

## Effect entry

Plugin modules import Effect through its public specifiers; `effectEntry` (`scripts/effect-entry.ts`) resolves them to the wrappers in `src/`.
