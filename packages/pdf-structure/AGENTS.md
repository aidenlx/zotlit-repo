# @zotlit/pdf-structure

[README.md](README.md) has the map. `src/vendor/*.js` are copies of `zotero/pdf.js` and `zotero/reader` files.

## Running the golden parity test

The oracle is a local checkout of `zotero/zotero` with its submodules initialised and pinned to the
commits `src/parity.test.ts` names:

```sh
ZOTLIT_ZOTERO_CHECKOUT=/path/to/zotero pnpm --filter @zotlit/pdf-structure test
```
