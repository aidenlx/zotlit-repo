# @zotlit/cloud-contract

`zotlit-cloud` owns the contract; this package holds a copy so that the public repository builds and tests with no access to the private one.

- Change the contract in `zotlit-cloud`, then refresh the copy with `node packages/scripts/scripts/vendor-upstream.ts cloud-contract`.
- Both repositories use one Effect version.

## Entries

Plugin code imports the root entry or `lines`. The `fake` and `server` entries are test support.
