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

## Content pipeline

- **Collections:** Keep compile-time imports inside macro arguments so the transform removes them from app modules.
- **Dates:** [`src/client.tsx`](src/client.tsx) loads `temporal-polyfill` before hydration in a browser without Temporal, such as Safari, so browser code calls Temporal inside functions and components, which run after it loads. Format a Temporal value with `Intl.DateTimeFormat` through its `epochMilliseconds`: engines format a Temporal object differently, and the server and the browser must give the same string.

## Routing

- **Redirects and headers:** [`src/lib/v1-redirects.ts`](src/lib/v1-redirects.ts) owns the v1 permalink table, [`src/lib/v2-redirects.ts`](src/lib/v2-redirects.ts) the moved-docs-page table (one entry for each moved page; for a moved heading, see [ADR 0007](docs/adr/0007-docs-redirects-preserve-permalinks-and-editions.md)), [`src/lib/redirects.ts`](src/lib/redirects.ts) their match order, and [`src/lib/headers.ts`](src/lib/headers.ts) owns the header table; a Vite plugin in [`vite.config.ts`](vite.config.ts) renders them into the Build Output's `assets/_redirects` and `_headers`, which the Cloudflare asset layer answers without a Worker invocation. A path under `runWorkerFirst` takes its headers from the Worker; `_headers` reaches the asset layer alone.
- **Search:** [`src/routes/api/search.ts`](src/routes/api/search.ts) serves `/api/search` from `createFromSource` over the docs loader alone, so the changelog and the blog stay unindexed. Its only `createFileRoute` property is `server`, which keeps it out of the client route tree.
- **Prerendering:** [`src/lib/prerender-pages.ts`](src/lib/prerender-pages.ts) lists every route `tanstackStart({ pages })` writes into the client output — the Markdown surface, the SEO endpoints, and each HTML page whose body is settled at build time. Vite loads its config outside the app's module graph, so the content half of that list comes from [`src/lib/content-scan.ts`](src/lib/content-scan.ts), which reads the content directory instead of the collections. [ADR 0051](../../docs/adr/0051-the-docs-site-prerenders-asset-first-and-falls-through-to-an-ssr-worker.md) explains the shape.
- **Negotiation:** In [`src/server.ts`](src/server.ts), the asset call keeps `redirect: "manual"`, so a `_redirects` rule still reaches the reader as its own redirect.
- **GitHub data:** The `GITHUB_TOKEN` Worker secret raises the API rate limit. Each source has one `queryOptions` beside its GET `createServerFn`: `repoStatsQuery` in [`src/components/repo-datum.tsx`](src/components/repo-datum.tsx), `releaseSnapshotQuery` in [`src/components/release-snapshot.tsx`](src/components/release-snapshot.tsx), whose provider feeds the MDX components. A prerendered page carries its build time, so it refetches once after hydration.

## Styling

- **Toasts:** Use `toast.add()` from [`src/components/ui/toast.tsx`](src/components/ui/toast.tsx) for transient action feedback (save, download, copy, disconnect, and completed edits). Keep persistent state, errors with recovery controls, and required confirmations inline.

[`DESIGN.md`](DESIGN.md) is the one source of the "Journal" design: tokens in the front matter, rules in the prose.

- **Add a token:** Line heights go in [`src/styles.css`](src/styles.css).
- **Fonts:** The metric-adjusted local fallback faces in [`src/styles.css`](src/styles.css) keep font swaps shift-free, so only Gelasio is preloaded (in [`src/routes/__root.tsx`](src/routes/__root.tsx)); Inter and IBM Plex Mono ride their fallbacks, and the Archivo wordmark falls under `assetsInlineLimit` and is inlined.
- **Owned layout slots:** `src/layouts/` vendors three fumadocs slots — [home header](src/layouts/home/slots/header.tsx), [docs sidebar](src/layouts/docs/slots/sidebar.tsx), and [docs page footer](src/layouts/docs/page/slots/footer.tsx) — plus [`src/components/banner.tsx`](src/components/banner.tsx), whose `height` is a floor so the strip wraps rather than overflows. Each vendors only its own file and imports everything else from package entry points, so a fumadocs bump means re-diffing four files. [`src/components/docs-subnav.tsx`](src/components/docs-subnav.tsx) wraps the packaged docs header for the mobile double-hairline instead of vendoring it.

## SEO and machine endpoints

- **Page head:** [`src/routes/__root.tsx`](src/routes/__root.tsx) carries the site-wide defaults; TanStack merges head tags by `name`/`property`, so a page names only what differs.
- **Binary assets:** the OG cards ([`src/lib/og-card.tsx`](src/lib/og-card.tsx), [`src/lib/og-cards.ts`](src/lib/og-cards.ts)) and the agent-skill archives ([`src/lib/agent-skills.ts`](src/lib/agent-skills.ts)) are emitted by the `machineAssets` plugin in [`vite.config.ts`](vite.config.ts), which also serves them in dev. They skip the prerender pass because it writes every response as text, and they need Node — takumi renders natively and the archives read the workspace.

## Deployment

- The production Worker serves `zotlit.com` and `zotlit.aidenlx.site`, which redirects to `zotlit.com`; a deploy replaces the Worker's custom domains with the list in the config.
- **Media:** the docs images (`.webp`) and the recordings' clips (H.264 `.mp4` under `learn` and `landing`) are plain Git files in `public/img`. Each deploy and each Preview carries its own copy, so commit a new or replaced file with the page that shows it.
- **Old media bucket:** the R2 bucket `zotlit-docs-media` (`media.zotlit.com`) serves the clips of `stable` until the first promotion of `next` that holds the files in Git. A bucket lock keeps its objects from being replaced or deleted. Changes to the bucket need the maintainer's approval.
- Five settings live in the Cloudflare dashboard rather than in `cloudflare.config.ts`, and survive a deploy: each Worker route is set to **fail open**, so a Worker outage falls through instead of erroring; **AI Crawl Control** blocks the abusive crawler operators; one **WAF rate-limit rule** covers the HTML page paths; **Web Analytics** is enabled for the site token the build reads; and **Image Transformations** is enabled for the `zotlit.com` zone.

## Generated template-data reference

[`src/lib/template-contract/sections.ts`](src/lib/template-contract/sections.ts) owns the section structure. The `_*.mdx` partials beside the generated page own supplementary prose.

`<ContractTable>` reads `src/lib/template-contract/generated/page-model.json` with the types in [`model.ts`](src/lib/template-contract/model.ts), so readers get precomputed rows. The builder, [`page-model.ts`](src/lib/template-contract/page-model.ts), and its parsers run only in the generator and in tests.

## Generated Functions and methods reference

[`src/lib/query-functions/reference.ts`](src/lib/query-functions/reference.ts) owns the page structure; the framing prose sits in [`scripts/generate-query-functions.ts`](scripts/generate-query-functions.ts).

## Content and writing docs

Custom MDX components (`src/components/`) are imported per-page in the `.mdx`, not registered in [`src/components/mdx.tsx`](src/components/mdx.tsx); wrap them in `not-prose` and style over `--color-fd-*` tokens (see [`src/components/action-link.tsx`](src/components/action-link.tsx)).

Give any heading that is a deep-link target (linked from another page, a changelog entry, or an issue reply as `/path#anchor`) a stable custom anchor via fumadocs' `[#slug]` syntax, e.g. `## Section title [#bulk]`. The auto-generated slug tracks the heading text, so rewording it silently breaks inbound links; a short custom id does not. Reference: https://www.fumadocs.dev/docs/markdown#toc-settings

When a heading that was a link target goes, keep its old anchor with an empty `<span id="old-id" />` at the start of the paragraph or list item that now holds its content; the live heading ids stay as they are. For content inside an `<Accordion>`, put the span just before that `<Accordion>`, inside `<Accordions>`, with `data-accordion-value` set to the accordion's title: the reader lands on its header, and `<Accordions>` opens it once the page runs. The Markdown edition drops these spans.

**Images:** Render JSX images through [`DocsImage`](src/components/docs-image.tsx) or `@unpic/react`. Put screenshots under `public/img/<collection>/` as `.webp`, reference them with root-relative `/img/...` paths, and convert source images with `cwebp`.

Adding a page type to the social (OG) cards: add its entry to `ogTypes` in [`src/lib/shared.ts`](src/lib/shared.ts), give it a card in [`src/lib/og-cards.ts`](src/lib/og-cards.ts), and name it on the page's `pageHead({ card: { type: "<type>", … } })` (see [`src/lib/seo.ts`](src/lib/seo.ts)).
