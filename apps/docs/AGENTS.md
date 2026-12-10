<!-- intent-skills:start -->

## Skill Loading

Use the repository’s installed Intent. If it is unavailable, report the missing dependency instead of downloading a replacement.
Before editing files for a substantial task:

- Run `pnpm exec intent list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `pnpm exec intent load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.

<!-- intent-skills:end -->

The block above is vendor-generated. This repo's own skills come first — load them by name, and reach for `@tanstack/intent` only where no repo skill covers the task, running its commands in `apps/docs`.

# @zotlit/docs

## Commands

- `pnpm --filter @zotlit/docs deploy:beta` — build and deploy Pre-release Docs with `--mode beta`. The mode picks the line at **build** time, so the beta line needs its own build. Production deploys from `stable` alone.
- `pnpm exec turbo run generate:template-data --filter=@zotlit/docs` — regenerate the template-data reference page.
- `pnpm exec turbo run generate:query-functions --filter=@zotlit/docs` — regenerate the Functions and methods reference page. The build runs it too.

## Content pipeline

- **Collections:** Read [`content.config.ts`](content.config.ts) for schemas and Markdown editions, and [`source.config.ts`](source.config.ts) for global MDX and syntax-highlighting options. Keep compile-time imports inside macro arguments so the transform removes them from app modules.
- **Dates:** This workerd app uses native `Date` in its date helpers, RSS feed, and git-date consumers; keep those runtime boundaries when changing date handling.

## Routing

- **Redirects and headers:** [`src/lib/v1-redirects.ts`](src/lib/v1-redirects.ts) owns the v1 permalink table, [`src/lib/v2-redirects.ts`](src/lib/v2-redirects.ts) the moved-docs-page table (see [how to add a move](docs/adr/0007-docs-redirects-preserve-permalinks-and-editions.md#add-a-moved-page)), [`src/lib/redirects.ts`](src/lib/redirects.ts) their match order, and [`src/lib/headers.ts`](src/lib/headers.ts) owns the header table; a Vite plugin in [`vite.config.ts`](vite.config.ts) renders them into the Build Output's `assets/_redirects` and `_headers`, which the Cloudflare asset layer answers without a Worker invocation. A path under `runWorkerFirst` takes its headers from the Worker; `_headers` reaches the asset layer alone.
- **Search:** [`src/routes/api/search.ts`](src/routes/api/search.ts) serves `/api/search` from `createFromSource` over the docs loader alone, so the changelog and the blog stay unindexed. Its only `createFileRoute` property is `server`, which keeps it out of the client route tree and out of any prerender pass.
- **Markdown editions:** Every Markdown answer sends `X-Robots-Tag: noindex` and a `Link` header naming its HTML page canonical, and a page path whose answer follows `Accept` sends `Vary: Accept`: [`src/server.ts`](src/server.ts) sets them on what passes through the Worker, and [`src/lib/headers.ts`](src/lib/headers.ts) on the editions the asset layer answers alone.
- **Prerendering:** [`src/lib/prerender-pages.ts`](src/lib/prerender-pages.ts) lists every route `tanstackStart({ pages })` writes into the client output — the Markdown surface, the SEO endpoints, and each HTML page whose body is settled at build time. Vite loads its config outside the app's module graph, so the content half of that list comes from [`src/lib/content-scan.ts`](src/lib/content-scan.ts), which reads the content directory instead of the collections. [ADR 0051](../../docs/adr/0051-the-docs-site-prerenders-asset-first-and-falls-through-to-an-ssr-worker.md) explains the shape.
- **Negotiation:** [`src/server.ts`](src/server.ts) is the Worker's entry — it wraps the default TanStack Start handler, so `cloudflare.config.ts` points `entrypoint` at it. `runWorkerFirst` puts the Worker ahead of the asset layer on the HTML page paths alone; there it applies fumadocs' `isMarkdownPreferred` and rewrites the path with `negotiatedContentRoute` from [`src/lib/markdown-routes.ts`](src/lib/markdown-routes.ts), then hands the request to the `ASSETS` binding and falls through to SSR only when no file answers. The asset call keeps `redirect: "manual"`, so a `_redirects` rule still reaches the reader as its own redirect.
- **GitHub data:** [`src/lib/release-data.ts`](src/lib/release-data.ts) fetches the install pages' Version Ledger and `.xpi` link plus the community counters, each failing soft. The `GITHUB_TOKEN` Worker secret raises the API rate limit. Each source has one `queryOptions` beside its GET `createServerFn`: `repoStatsQuery` in [`src/components/repo-datum.tsx`](src/components/repo-datum.tsx), `releaseSnapshotQuery` in [`src/components/release-snapshot.tsx`](src/components/release-snapshot.tsx), whose provider feeds the MDX components. The route loader awaits `context.queryClient.query` with it (the snapshot only on install pages and `installLessonSlugs`), the component reads `useSuspenseQuery`, and the SSR integration dehydrates it. A prerendered page carries its build time, so it refetches once after hydration.
- **Outside APIs:** a server function reads one only through `cached(key, freshness, fetcher)` in [`src/lib/swr-cache.ts`](src/lib/swr-cache.ts), the one file the `fetch` ban exempts: it keeps the last good answer up to 7 days in the Workers Cache, answers a stale one at once while `waitUntil` refreshes it, and falls back to an older one when a fetch fails.

## Styling

- **Toasts:** Use `toast.add()` from [`src/components/ui/toast.tsx`](src/components/ui/toast.tsx) for transient action feedback (save, download, copy, disconnect, and completed edits). The root shell mounts `Toaster` once. Keep persistent state, errors with recovery controls, and required confirmations inline.

[`DESIGN.md`](DESIGN.md) is the one source of the "Journal" design: tokens in the front matter, rules in the prose.

- **Add a token:** edit the `DESIGN.md` front matter and run `pnpm --filter @zotlit/docs generate:design-tokens`. Line heights go in [`src/styles.css`](src/styles.css). `pnpm lint:styles` fails until [`src/lib/cn.ts`](src/lib/cn.ts) merges the token.
- **Fonts:** Fontsource serves all four faces from this package's own assets. Its metric-adjusted local fallback faces keep font swaps shift-free, so only Gelasio is preloaded (in [`src/routes/__root.tsx`](src/routes/__root.tsx)); Inter and IBM Plex Mono ride their fallbacks, and the Archivo wordmark falls under `assetsInlineLimit` and is inlined.
- **Owned layout slots:** `src/layouts/` vendors three fumadocs slots — [home header](src/layouts/home/slots/header.tsx), [docs sidebar](src/layouts/docs/slots/sidebar.tsx), and [docs page footer](src/layouts/docs/page/slots/footer.tsx) — plus [`src/components/banner.tsx`](src/components/banner.tsx), whose `height` is a floor so the strip wraps rather than overflows. Each vendors only its own file and imports everything else from package entry points, so a fumadocs bump means re-diffing four files. [`src/components/docs-subnav.tsx`](src/components/docs-subnav.tsx) wraps the packaged docs header for the mobile double-hairline instead of vendoring it.

## SEO and machine endpoints

- **Page head:** [`src/routes/__root.tsx`](src/routes/__root.tsx) carries the site-wide defaults; TanStack merges head tags by `name`/`property`, so a page names only what differs.
- **Binary assets:** the OG cards ([`src/lib/og-card.tsx`](src/lib/og-card.tsx), [`src/lib/og-cards.ts`](src/lib/og-cards.ts)) and the agent-skill archives ([`src/lib/agent-skills.ts`](src/lib/agent-skills.ts)) are emitted by the `machineAssets` plugin in [`vite.config.ts`](vite.config.ts), which also serves them in dev. They skip the prerender pass because it writes every response as text, and they need Node — takumi renders natively and the archives read the workspace.

## Deployment

- Two lines, both in [`cloudflare.config.ts`](cloudflare.config.ts), each built from its own branch by [`.github/workflows/docs-deploy.yml`](../../.github/workflows/docs-deploy.yml): a push to `next` deploys the `beta` mode (Pre-release Docs, `DOCS_LINE=beta`) to beta.zotlit.com, and a push to `stable` deploys the `production` mode to zotlit.com. The production Worker serves `zotlit.com` and `zotlit.aidenlx.site`, which redirects to `zotlit.com`; a deploy replaces the Worker's custom domains with the list in the config.
- **Pull request previews:** [`.github/workflows/docs-preview.yml`](../../.github/workflows/docs-preview.yml) builds a pull request that touches the docs closure in the mode of its base (`stable` gives `production`, every other base `beta`) and deploys it as the Cloudflare Preview `pr-<N>` of the `zotlit-docs` Worker, the Worker whose Preview URLs are on.
- **Media store:** the docs images (the `.webp` screenshots, stills and posters under `/img`) and the recordings' videos (the H.264 `.mp4` clips under `/img/learn` and `/img/landing`) load from the R2 bucket `zotlit-docs-media` on its custom domain `https://media.zotlit.com`, which serves byte ranges as Safari needs. [`media.json`](media.json) records each `/img/...` path with its key and pixel size, and a test checks that it matches the media files in the checkout. The build takes the record and those files, so a clone without Git LFS builds the site. It hands the pages the media URLs through the `__MEDIA_URLS__` define, on `VITE_MEDIA_ORIGIN` or else `https://media.zotlit.com`, and leaves the recorded files out of the Build Output. The player loads a clip as a plain `<video>` source, so the bucket needs no CORS rule. [`scripts/upload-media.ts`](scripts/upload-media.ts) `--help` gives the upload's bucket, headers and credentials.
  - **Add or replace an image:** save the `.webp` under `public/img/<collection>/` and run `pnpm --filter @zotlit/docs upload:media` with the R2 credentials that `--help` names. The run records the file in `media.json` and uploads each key the bucket lacks. Commit `media.json` with the page that shows the image. The old object stays in the bucket.
  - **Add or replace a clip:** commit the new `.mp4` at one of those paths, with the `media.json` that `pnpm --filter @zotlit/docs upload:media --dry-run` records, and merge it: Pre-release Docs gets it on the merge into `next`, production on the merge into `stable` that holds it. A new landing case also turns on its player in `CLIPS` ([`src/components/landing/workflow.tsx`](src/components/landing/workflow.tsx)). Both deploy workflows set the origin and run `pnpm --filter @zotlit/docs upload:media` between the build and the Worker upload, which uploads every key the bucket lacks, so the new key is in the bucket before a live page names it. A failed upload stops the job before the deploy, and the live pages keep their old keys. The old object stays in the bucket.
  - **Check an upload:** the clip is live when the workflow's Upload media step prints its new key as `uploaded` or `present` (`gh run view <run-id> --log`) and `https://media.zotlit.com/<key>` answers a `Range: bytes=0-99` GET with `206` and `Content-Range`; a key the bucket lacks answers `404`. An image is live when `https://media.zotlit.com/<key>` answers `200` with `Content-Type: image/webp`. Before you push, `pnpm --filter @zotlit/docs upload:media --dry-run` lists the keys your checkout makes, `missing` or `present`, or `not checked` without credentials; run `git lfs pull` first and find the new clip's key in that list, since a file still a Git LFS pointer is left out.
  - **Credentials:** the step reads three repository secrets; `--help` names them and the token's scope. A `HEAD <key> answered 403` or a `Set R2_…` error means those secrets need the maintainer: once they are fixed, run the workflow again from its `workflow_dispatch` trigger. Each change to the token, the bucket or its domain, deleting objects included, needs the maintainer's approval first.
- Five settings live in the Cloudflare dashboard rather than in `cloudflare.config.ts`, and survive a deploy: each Worker route is set to **fail open**, so a Worker outage falls through instead of erroring; **AI Crawl Control** blocks the abusive crawler operators; one **WAF rate-limit rule** covers the HTML page paths; **Web Analytics** is enabled for the site token the build reads; and **Image Transformations** is enabled for the `zotlit.com` zone.

## Generated template-data reference

`content/docs/reference/templates/data.mdx` is generated from the `zt` type comments in `packages/db/src/lib/context/`. Edit those comments, run `pnpm --filter @zotlit/db generate:contract`, then run the Turbo task above.

[`src/lib/template-contract/sections.ts`](src/lib/template-contract/sections.ts) owns the section structure. The `_*.mdx` partials beside the generated page own supplementary prose.

The same task writes the page model to `src/lib/template-contract/generated/page-model.json`. Commit it with the page. `<ContractTable>` reads that file with the types in [`model.ts`](src/lib/template-contract/model.ts), so readers get precomputed rows. The builder, [`page-model.ts`](src/lib/template-contract/page-model.ts), and its parsers run only in the generator and in tests.

The page's Markdown edition renders each `<ContractTable>` as a GFM table: the component returns [`renderContractTableMarkdown()`](src/lib/template-contract/gfm.ts) when `asMarkdown()` is set, through the components map in [`src/lib/markdown-editions.tsx`](src/lib/markdown-editions.tsx).

## Generated Functions and methods reference

`content/docs/reference/functions-and-methods.mdx` is generated from the published Query Schema of `@zotlit/item-query`, so its descriptions come from the function registry in `packages/item-query/src/filter-functions.ts`. Edit them there, then run the Turbo task above. The build runs the generator, and an entry without a description fails it. [`src/lib/query-functions/reference.ts`](src/lib/query-functions/reference.ts) owns the page structure; the framing prose sits in the script.

## Content and writing docs

Custom MDX components (`src/components/`) are imported per-page in the `.mdx`, not registered in [`src/components/mdx.tsx`](src/components/mdx.tsx); wrap them in `not-prose` and style over `--color-fd-*` tokens (see [`src/components/action-link.tsx`](src/components/action-link.tsx)).

Give any heading that is a deep-link target (linked from another page, a changelog entry, or an issue reply as `/path#anchor`) a stable custom anchor via fumadocs' `[#slug]` syntax, e.g. `## Section title [#bulk]`. The auto-generated slug tracks the heading text, so rewording it silently breaks inbound links; a short custom id does not. Reference: https://www.fumadocs.dev/docs/markdown#toc-settings

When a heading that was a link target goes, keep its old anchor with an empty `<span id="old-id" />` at the start of the paragraph or list item that now holds its content; the live heading ids stay as they are. For content inside an `<Accordion>`, put the span just before that `<Accordion>`, inside `<Accordions>`, with `data-accordion-value` set to the accordion's title: the reader lands on its header, and `<Accordions>` opens it once the page runs. The Markdown edition drops these spans.

**Images:** Render JSX images through [`DocsImage`](src/components/docs-image.tsx) or `@unpic/react`. Put screenshots in the media store as `.webp` (see Media store), reference them with root-relative `/img/...` paths, and convert source images with `cwebp`. [`remark-media-images.ts`](src/lib/remark-media-images.ts), set in [`source.config.ts`](source.config.ts), gives each Markdown image its size from `media.json`, or from the file when the record lacks it.

Adding a page type to the social (OG) cards: add its entry to `ogTypes` in [`src/lib/shared.ts`](src/lib/shared.ts), give it a card in [`src/lib/og-cards.ts`](src/lib/og-cards.ts), and name it on the page's `pageHead({ card: { type: "<type>", … } })` (see [`src/lib/seo.ts`](src/lib/seo.ts)).
