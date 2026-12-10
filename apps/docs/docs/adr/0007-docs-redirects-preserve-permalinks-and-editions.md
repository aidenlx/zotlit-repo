# Docs redirects preserve permalinks and editions

## Context

The docs site must keep old links usable across site versions and locales. The build publishes redirects and response metadata with the assets so stable rules can apply without rendering pages.

## Redirect tables

### Add a moved page

Add one entry in `apps/docs/src/lib/v2-redirects.ts`. Use a root-relative old `/docs/…` path and a live destination under `/docs` or `/learn`. Use paths without trailing slashes, query strings, or fragments. Point any existing move or v1 `PAGE_MAP` entry for that page directly to the final destination, so there is one hop. For a moved heading, keep the old heading id at the destination because the browser carries the original fragment without sending it to the server.

The build emits a permanent 308 for the page and both Markdown forms in both locales, even when Chinese content falls back to English. It does not generate a separate social-card redirect. The tests compare the destinations to published routes, check every derived edition, and detect chains in the emitted rules.

## Changelog misses

The plugin can link directly to any released tag. The earliest 2.0.0 alphas predate the docs changelog, so give versions older than the first changelog entry a permanent 308 to the changelog on both lines. For other misses on production, hand the request to the Pre-release Docs line with a temporary 307. A miss on the Pre-release Docs line returns 404 to avoid a loop. Apply the same policy to HTML, Markdown, and social cards, using the destination for the same resource kind.
