# @zotlit/cloud-contract

The vendored copy of the ZotLit Cloud api contract: one Effect `HttpApi` definition that the api Worker of `zotlit-cloud` implements and that a ZotLit plugin calls. `zotlit-cloud` owns the contract; this package holds a copy so that the public repository builds and tests with no access to the private one.

- Change the contract in `zotlit-cloud`, then refresh the copy.
- Both repositories use one Effect version.

## Entries

Plugin code imports the root entry or `lines`. The `fake` and `server` entries are test support.

## Refresh

From the repository root:

```sh
node packages/scripts/scripts/vendor-upstream.ts cloud-contract [ref] [--checkout <path>]
```

The command reads a local checkout of `zotlit-cloud`, because the repository is private. The default checkout is the `zotlit-cloud` folder beside this repository's workspace root; in a worktree, pass `--checkout`.
