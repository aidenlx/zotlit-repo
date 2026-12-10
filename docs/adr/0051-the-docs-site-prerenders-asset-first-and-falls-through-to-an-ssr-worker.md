# The docs site prerenders asset-first and falls through to an SSR Worker

The docs site moves from a patched pre-release Next.js on Vercel to TanStack Start on Cloudflare Workers. Two forces shape the deployment: hosting has to stay free at current traffic, and some routes have to answer at request time. A fully static export would meet the first force and fail the second; a fully server-rendered site would meet the second and spend a Worker invocation on every request, including the ones a CDN can answer on its own.

The site therefore deploys as **one Worker with a static-asset binding, and prerenders every route that is safe to build ahead of time**. Cloudflare serves a prerendered file straight from the asset layer, unmetered and free; a request with no matching file falls through to the SSR Worker. Server rendering stays scoped to routes with request-time behavior: the release-fact endpoints behind the install pages' ledger and the landing and community pages' counters, the search endpoint, the Pre-release Docs fallback on the changelog surfaces — which runs only when a version misses the asset layer — and the English fallback for a `/zh-CN` page that has no Chinese file, which likewise misses the asset layer because only native Chinese editions prerender. The pages with GitHub data — the landing and community counters, the install pages' snapshot — prerender with the facts their build saw, and the browser replaces them with the latest after mount. Redirects and headers stay in the asset layer as generated `_redirects` and `_headers` files, so a v1 permalink costs no invocation at all.

Markdown negotiation and video clips are the two places where asset-first costs something. An agent that sends `Accept: text/markdown` on a bare page URL expects the authored Markdown edition, and the asset layer answers before the Worker ever sees the header. The Worker is therefore registered ahead of the assets on the HTML page paths, through scoped `run_worker_first` globs: it applies fumadocs' `isMarkdownPreferred` check, and hands the request back to the prerendered asset when the reader wants HTML. Every HTML page view thus spends one Worker invocation, and the authored Markdown editions — including the `<ContractTable>` tables rendered as GFM — stay the negotiated payload instead of Cloudflare's auto-converting "Markdown for Agents".

The asset layer also answers a `Range` request with 200 and the whole file, and Safari plays a video only from a 206 answer. The Worker therefore runs first on `/img/*.mp4` too, and cuts the requested range from the asset.

## Consequences

- The daily free-plan request quota is consumed by HTML page views, clip requests, and the SSR routes; images, CSS, JS, `.md` editions, feeds, and redirects never touch it. AI Crawl Control per-crawler blocks and one WAF rate-limit rule run before the Worker to keep that budget from being spent by a crawler storm.
- The worst case is a degradation, not an outage: with the quota exhausted, worker-first HTML paths fall back to their prerendered assets — losing negotiation, keeping the pages — clips lose their 206 answers, and the SSR routes stay unavailable until the UTC reset.
- Adding a request-time feature means dropping one route out of the prerender list, not moving the site to another platform. Cloudflare bindings stay available to every server route.
- Authored Markdown stays a build output of the content pipeline rather than a runtime conversion, so the Markdown edition of a page is reviewable in the repo and identical for every consumer.

## Worker routing and canonical URLs

Only the selected page sections and the clips need the worker-first route patterns.
Excluding a route from worker-first prevents a request with
no asset from reaching the Worker. Markdown editions in those page
sections must still be eligible to reach it so a missing changelog
edition can use the pre-release fallback.

## Machine routes and page metadata

Keep release data, community counts, search, and social-card misses in server-only route files. A route with only a `server` property stays out of the browser route tree and the prerender pass. Keep the default multilingual tokenizer so it can segment Chinese.

Use the post path for the giscus discussion so a title change cannot detach its thread.

The docs loader has no icon plugin: `apps/docs/src/lib/sidebar-tree.ts` projects the page tree to a typed shape that the server function can serialize, with icon names in place of React elements, and the layout route resolves those names through one closed map (and the content schemas accept only names in that map) so icons prerender at build time. Rejected: loading any Lucide icon name in the browser through `lucide-react/dynamic`, because the prerendered HTML then has no icon and the icon appears late. Accepted limit: the icon map holds only `Book` (add new icons to the map when needed) and the projection keeps only text labels (no loader produces React-element labels). [Sidebar serialization](https://github.com/aidenlx/zotlit-repo/issues/104) · [PR 247](https://github.com/aidenlx/zotlit-repo/pull/247)

## Shared page components

Use native anchors for locale changes so the router does not apply its outgoing locale rewrite.

The legacy notice uses the redirect's `from=v1` and `src` query values. Treat a locale hint alone as insufficient to show it. Validate the source as a path before appending it to the fixed archive origin. Preserve the original archive locale when a reader chooses the English edition of the new page. Because the prerender has no arrival query, the notice reads the router location in the browser after hydration, so prerendered HTML shows no notice and a client navigation removes it; dismissal applies to the arrival URL's path and query. Accepted limit: dismissal is kept in memory only (returning to the same arrival URL in the same session keeps the notice dismissed, while a reload shows it again). [Redirect notice](https://github.com/aidenlx/zotlit-repo/issues/105) · [PR 247](https://github.com/aidenlx/zotlit-repo/pull/247)

Page loaders supply initial release data only for the install pages and the install lesson. Refresh after mount, and keep the baked facts on a failed lookup.

The ledger uses a status row when a channel has no active release and omits the ledger when the facts are unavailable.

## Prerender inventory and locale selection

Keep English paths unprefixed, Chinese paths under the v1-compatible `/zh-CN` prefix, and English as the fallback for missing content.

Use the first browser language at the pre-paint head script and let any Chinese locale, including Traditional Chinese, trigger the published Chinese edition suggestion. The head marker shows the strip in the already rendered page. A saved English choice suppresses that suggestion, and choosing English or closing the strip clears its marker immediately. Persist the choice when browser storage is available. A blocked read skips only persistence, and the suggestion and the language choice still work. [Browser storage](https://github.com/aidenlx/zotlit-repo/issues/112) · [PR 247](https://github.com/aidenlx/zotlit-repo/pull/247)

## Content inputs and publication dates

Build an ISO publication day from the first Git author date in UTC. Use full history and fail for a shallow or absent clone.

Keep Date at the Worker boundary for the render year and UTC release labels because this runtime lacks Temporal.

## Markdown assets and links

Rewrite localized Markdown link destinations by source offset to preserve code, image destinations, labels, titles, and unrelated URLs. A definition used by an image remains in its authored form. HTML and JSX links keep their authored destinations, except components such as ActionLink that render ordinary Markdown. A Markdown destination that starts with `\/` is localized as one that starts with `/`, and the English direction decodes backslash escapes to find the `/zh-CN` prefix before removing it. Accepted limit: a character reference such as `&#47;` or `&sol;` at the start of a destination stays as written. [Link rewriting](https://github.com/aidenlx/zotlit-repo/issues/113) · [PR 243](https://github.com/aidenlx/zotlit-repo/pull/243)

## Release-data boundary

Release API calls run in the Worker and use its GitHub token only for the API host. Raw files and GitHub assets that redirect to storage use unauthenticated requests. An unavailable lookup omits its affected facts. Each fetch checks its response against an Effect schema — releases, plugin manifests, Companion manifests, repository stars, and plugin statistics — and returns null when the shape does not match, so a malformed Companion manifest removes only the Companion facts. Accepted limit: validation is per response, so one malformed entry in the GitHub release list drops the whole list (leaving release dates and the Obsidian pre-release ledger unavailable until corrected), and a manifest `version` must be valid SemVer for channel comparison. [Release snapshot validation](https://github.com/aidenlx/zotlit-repo/issues/117) · [PR 247](https://github.com/aidenlx/zotlit-repo/pull/247)

The stable plugin ledger follows the publish repository's manifest. Choose the highest semver pre-release rather than relying on GitHub creation order, which a re-cut tag can change. Fetch stars and downloads independently so a missing count cannot take the repository link away.

Keep lesson ticks optional when browser storage is unavailable.
A failed language-choice write can show the suggestion again on a
later visit.
