# Docs redirects preserve permalinks and editions

Links to the docs site live in released plugins, in researchers' notes and in other sites, so each old link must keep working across site versions and locales. The build publishes the redirects and the response headers as static rules beside the assets, so they apply without rendering a page.

## Consequences

- For a moved heading, keep the old heading id at the destination: the browser keeps the fragment and does not send it to the server, so no redirect rule can carry it.
