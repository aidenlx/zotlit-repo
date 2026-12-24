# @zotlit/pdf-outline

Generates the outline of a PDF that has no bookmarks. It reads the
page-structure record of `@zotlit/db/pdf-record`, and a small model decides
which lines are headings. It runs in a Web Worker and in Node.js.

The maintainer limits the weights to the free local desktop plugin, so no
Cloud, mobile or search-index code imports this package.

## Using it

```ts
const model = loadOutlineModel({ wasm, net, tree });
const steps = generateOutline(record, model);
let step = steps.next();
while (!step.done) {
  // Do other work here: a book takes seconds, and one step some milliseconds.
  step = steps.next();
}
const entries = step.value;
```

The bytes of `wasm`, `net` and `tree` are the Pack Entries
`pdf-outline-runtime`, `pdf-outline-net` and `pdf-outline-tree` of the ZotLit
Resource Pack. The pack takes them from `model/`.

`generateOutline` does not read the bookmarks in the record. The caller leaves
out a PDF that has them.

## How a line becomes an entry

| Step                             | Module                                           |
| -------------------------------- | ------------------------------------------------ |
| Rows, repeated lines, body style | `src/layout.ts`, `src/similar.ts`                |
| Running heads and page numbers   | `src/furniture.ts`                               |
| 124 values for each line         | `src/features.ts`, `src/patterns.ts`             |
| The score of each line           | `src/model.ts`, with the Rust code in `runtime`  |
| Headings that the PDF names      | `src/anchors.ts`: heading tags, printed contents |
| Titles, levels and order         | `src/decode.ts`                                  |

The weights fit the exact values of the features. A change to a pattern, a
constant or an operation in the first three modules needs a new training.

## The runtime

`pnpm --filter @zotlit/pdf-outline build:runtime` builds `runtime/` with Rust
1.99.0 and tells whether the result is `model/pageline.wasm`, byte for byte.
