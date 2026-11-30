# Sitemap keys off TanStack `FileRouteTypes` and head metadata merges by identity

`src/lib/sitemap.ts` enumerates URLs through an exhaustive `Record` keyed off TanStack Start's generated `FileRouteTypes["to"]` minus the named machine routes (which are themselves type-checked against the route union). Adding a new page route fails typecheck until the route is placed in the sitemap or explicitly excluded.

## Decision

- **Drift-safe typed sitemap table.** Static and dynamic route tables cover every non-machine route in `FileRouteTypes["to"]` (matching the sibling `mx-repo` pattern). The docs index publishes once through its static entry, and nested pages publish through collection entries.
- **Real timestamps only.** Git modification days come from compiled bodies; blog posts fall back to their ISO publication day; native Chinese editions keep independent timestamps without inventing one for missing editions. Pages without a real date omit `<lastmod>`, and `<priority>` / `<changefreq>` are omitted because search engines ignore them.
- **Head tags and JSON-LD.** Head tags merge by identity so routes supply only fields differing from root: full titles containing the site name stay verbatim, otherwise append the site name (or use the site name alone); canonical URLs, social image dimensions/MIME/alt, and alternate media links are emitted per route. Technical docs emit `TechArticle` with the HTML page as `mainEntityOfPage`, absolute social image URL, actual content language, and distinct first/last Git days; only the maintainer handle maps to a GitHub profile; FAQ data uses visible question and answer text; JSON-LD serialization escapes `<` so it cannot terminate `<script>`.

## Considered Options

- **Next.js `app/sitemap.ts` keyed off `@next/routes` `AppRoutes` (`typedRoutes: true`)** (former ADR 0001): we built the original drift-safe sitemap on Next.js typed routes and replaced the route-union source with TanStack Start's `FileRouteTypes["to"]` during the TanStack Start migration (spec #846), keeping the exhaustive typed-table invariant.
- **Flat array concatenation of route groups**: ~15 lines shorter, but new routes drift out of the sitemap silently.

## Consequences

- Every new route or machine endpoint must be classified at compile time before the docs build passes.
- See [apps/docs/AGENTS.md](../../AGENTS.md) § "SEO and machine endpoints" for operational entry points.
