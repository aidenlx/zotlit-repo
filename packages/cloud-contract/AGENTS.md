# @zotlit/cloud-contract

The vendored copy of the ZotLit Cloud api contract: one Effect `HttpApi` definition that the api Worker of `zotlit-cloud` implements and that a ZotLit plugin calls. `zotlit-cloud` owns the contract; this package holds a copy so that the public repository builds and tests with no access to the private one.

- `zotlit-cloud/packages/contract/` is byte-identical to its source commit, which `zotlit-cloud/provenance.json` records. It carries the MIT licence of the contract (`LICENSE`). Change the contract in `zotlit-cloud`, then refresh the copy.
- The package is in the Worker zone (`zotlit.layer: "worker"`) and depends on `effect` only. Both repositories use one Effect version.
- oxlint, oxfmt and the comment check skip the copy. Lint type-checks the code that imports it.

## Entries

| Entry                           | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@zotlit/cloud-contract`        | The client side: `ZotlitApi`, the Schemas (`Account`, `Plan`), the conventions (`openEnum`, `opaqueId`, `Timestamp`, `REQUEST_ID_HEADER`), the problem errors with their codes (`ERROR_CODES`), the `BearerAuth` and `ClientVersion` middleware tags, `layerClientVersionClient`, the OAuth client constants, the token constants (`ACCESS_TOKEN_SECONDS`, `REFRESH_REUSE_SECONDS`, `CLOCK_TOLERANCE_SECONDS`), `OAuthApi` (the OAuth endpoints of the account origin with their Schemas) and `lineOrigins` |
| `@zotlit/cloud-contract/lines`  | `lineOrigins` alone: the account and api origins of a deploy line                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `@zotlit/cloud-contract/fake`   | `layerFake`: the handlers of the contract over a list of accounts, for tests                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `@zotlit/cloud-contract/server` | The handlers and the server middleware Layers that the fake builds on                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Plugin code imports the root entry or `lines`. The `fake` and `server` entries are test support.

## Client

`src/api-client.test.ts` is the proof that the contract works over the fetch client, the transport of the plugin: it builds `HttpApiClient.make(ZotlitApi)` over Effect's `FetchHttpClient` and reads `/v1/account` from the fake. A client supplies three Layers: the `HttpClient`, the bearer token (`HttpApiMiddleware.layerClientSecurity(BearerAuth, "bearer", token)`) and `layerClientVersionClient(version)`. Give `baseUrl` the api origin of the line.

The same test shows how to serve the fake in memory: `HttpApiBuilder.layer(ZotlitApi)`, provided with `layerFake(...)` and `HttpServer.layerServices`, becomes a web handler through `HttpRouter.toWebHandler`.

## Refresh

From the repository root:

```sh
node packages/scripts/scripts/vendor-upstream.ts cloud-contract [ref] [--checkout <path>]
pnpm exec turbo run test --filter=@zotlit/cloud-contract
pnpm lint
```

The command reads a local checkout of `zotlit-cloud`, because the repository is private. The default checkout is the `zotlit-cloud` folder beside this repository's workspace root; in a worktree, pass `--checkout`. It refuses a checkout with uncommitted changes under the copied paths, copies the files of the commit that `[ref]` names (default `HEAD`) and writes `provenance.json`.
