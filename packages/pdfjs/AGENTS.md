# @zotlit/pdfjs

The vendored build of the pdf.js-zotlit fork. For an engine update, build the fork first, then use `pnpm --filter @zotlit/pdfjs vendor --help` for the import command and its prerequisites.

After vendoring, regenerate `@zotlit/pdf-reader` through its scoped test task or `pnpm lint`. Its generated assets include the worker, decoders, styles and build identity from this package. `@zotlit/pdfjs-dist` is a separate upstream type copy used by Zotero types, not this engine's output.
