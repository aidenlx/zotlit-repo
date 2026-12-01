# @zotlit/shared

App-agnostic utilities consumed by several packages. `package.json` owns the public entry points; exports such as `@zotlit/shared/logging` name their entry without a file extension.

`@zotlit/shared/cannot-fail` is the one way to turn a failure that cannot happen into a defect: `cannotFail(reason)` pipes an Effect, and `cannotFail(reason, failure)` is the Effect of an impossible branch.

When changing library logging, read `src/logging.ts`: the module holds the sink for one JavaScript realm. The consuming app installs that sink, including in each Worker realm that uses it. The library does not configure app sinks.
