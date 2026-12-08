# Coding standards

Review-only standards for apps/zotero.

## Logging

Import `getLogger` directly from `@logtape/logtape` with a category rooted at `["zotlit", "zotero", ...]`.

This package is the app, so it owns `configure()` — `setupLogging()` in `src/lib/logger.ts` is the only call site. Never call it from feature code.
