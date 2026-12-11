# Host state

Read state a host owns — a PDF.js page's `renderingState`, the open document proxy, the DOM, the workspace — from the host at the moment of the ask, through a seam helper that reads it (`rendered()` in `packages/pdf-reader/src/core/viewer/pages.ts`, which the Reader API serves as `renderedPages()`). A private set, map, or snapshot filled by event replay is a **mirror**: it misses what stood before the subscription and keeps what the host has since dropped. An event listener acts on the event; what it needs comes from the host. Own only what the module itself produced — what it painted, what it registered.

In typed page callbacks, check plugin presence in the host plugin registry. The `zotlit` context wrapper exists independently of the plugin.
