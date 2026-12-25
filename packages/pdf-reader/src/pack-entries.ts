/** The Resource Pack entries that the Reader reads: the PDF.js worker script, and a file group of the `cmaps`, `standard_fonts` and `wasm` folders of `@zotlit/pdfjs`. */
export const PDFJS_PACK_ENTRIES = {
  worker: "pdfjs-worker",
  data: "pdfjs-data",
} as const;
