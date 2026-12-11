# The docs site prerenders asset-first and falls through to an SSR Worker

Hosting has to stay free at the current traffic, and some routes have to answer at request time. The docs site is therefore one Cloudflare Worker with static assets: every route that is safe to build ahead of time is prerendered, Cloudflare serves those files without a Worker invocation, and a request with no file falls through to the SSR Worker. The Worker runs before the assets only on the page sections and the video clips, because the asset layer answers without a look at the request headers.

## Considered Options

- **A fully static export**: it has no route that answers at request time.
- **A fully server-rendered site**: each request spends a Worker invocation, also one that the CDN can answer.
- **Cloudflare's "Markdown for Agents"**: it converts the HTML at run time. The authored editions, with the contract tables as GFM, can be reviewed in the repository and are the same for every consumer.

## Consequences

- On a page path, an agent that sends `Accept: text/markdown` gets the authored Markdown edition from the Worker. For a clip, the asset layer answers a `Range` request with 200 and the whole file, and Safari plays a video only from the 206 answer of the Worker.
- Pages with GitHub data prerender with the facts that their build saw; the browser refreshes them after mount and keeps the built facts when a lookup fails.
- Each request under the worker-first patterns (the pages, Markdown editions and redirects of the page sections, and the clips) and each SSR route use the daily request quota of the free plan. Images, CSS, JS, the changelog feed and the other redirects do not. AI Crawl Control blocks and one WAF rate-limit rule run before the Worker, so that a crawler storm cannot spend the quota.
- With the quota used up, the site degrades: the worker-first pages fall back to their prerendered files without negotiation, the clips lose their 206 answers, and the SSR routes are unavailable until the UTC reset.
- For a new request-time feature, take its route out of the prerender list. Cloudflare bindings are available to every server route.
- Keep search and the fallback for a missing social card in server-only route files, which stay out of the browser route tree, and out of the list in `prerender-pages.ts`.
- Keep English paths unprefixed, Chinese paths under `/zh-CN`, the prefix of the v1 site, and English as the fallback for missing content.
