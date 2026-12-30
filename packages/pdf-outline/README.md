# @zotlit/pdf-outline

Generates the outline of a PDF that has no bookmarks. It reads the
page-structure record of `@zotlit/db/pdf-record`, and a small model decides
which lines are headings. The package owns the worker, the load of the model
and the calculation. A host gives it the bytes and gets the entries.

The maintainer limits the weights to the free local desktop plugin, so no
Cloud, mobile or search-index code imports this package.

## Using it

```ts
const outliner = yield* makeOutliner({ workerSource, modelFiles });
const entries = yield* outliner.generate(key, readParts);
```

`workerSource` is the bundle of `src/worker/root.ts`, which the build of the
host makes. `readParts` reads the parts of the record, each one compressed with
raw deflate, as the store of `@zotlit/db/pdf-text` holds them.

The worker starts with the first PDF, reads one PDF at a time and stops after a
minute with no work. An interrupted `generate` stops it too. The outliner keeps
each outline by its key, so a text that is read again needs a new key.

### CPU and GPU

The network runs on the CPU with WebAssembly, or on the GPU with WebGPU. Both
use `net.bin`. The worker selects one, and the host has no setting for it.

- The worker starts on the CPU. It starts the GPU after its PDFs together have
  `GPU_START_LINES` lines, so that a book and a batch of papers use it. The
  first start of the GPU can take longer than it saves for one paper.
- When the GPU does not start, is only software or is lost, the worker computes
  the same PDF again on the CPU, and does not start the GPU again.
- A page with more lines than the network reads goes to the trees, which run on
  the CPU only.

The debug log tells which one computed each outline, and the error of the GPU.

`loadOutlineModel` and `generateOutline` of the main export do the same work
without a worker.

The bytes of `wasm`, `net` and `tree` are the Pack Entries
`pdf-outline-runtime`, `pdf-outline-net` and `pdf-outline-tree` of the ZotLit
Resource Pack. `wasm` is `model/pageline.wasm`. `net` and `tree` come from
`@zotlit/pdf-outline-model`.

The package does not read the bookmarks in the record. The host leaves out a PDF
that has them.

## How a line becomes an entry

| Step                             | Module                                           |
| -------------------------------- | ------------------------------------------------ |
| Rows, repeated lines, body style | `src/layout.ts`, `src/similar.ts`                |
| Running heads and page numbers   | `src/furniture.ts`                               |
| 124 values for each line         | `src/features.ts`, `src/patterns.ts`             |
| The score of each line           | `src/model.ts`, with `runtime` or `src/gpu`      |
| Headings that the PDF names      | `src/anchors.ts`: heading tags, printed contents |
| Titles, levels and order         | `src/decode.ts`                                  |

The weights fit the exact values of the features. A change to a pattern, a
constant or an operation in the first three modules needs a new training.

`@zotlit/pdf-outline-model` comes from the folder of that name in
`aidenlx/zotlit-models`, which also holds the record of the training. To ship new
weights, commit them there with their record and raise the version. The workflow
there uploads them to
`https://packages.zotlit.com/pdf-outline-model/<commit SHA>.tgz`. Then change
the address in the catalog of `pnpm-workspace.yaml`, and the pins of
`pdf-outline-net` and `pdf-outline-tree` in `apps/resources/package.json`.

## The runtime

`pnpm --filter @zotlit/pdf-outline build:runtime` builds `runtime/` with Rust
1.99.0 and tells whether the result is `model/pageline.wasm`, byte for byte.
