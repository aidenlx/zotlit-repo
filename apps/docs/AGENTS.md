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

The block above is vendor-generated. This repo's own skills come first — load them by name, and reach for `@tanstack/intent` only where no repo skill covers the task.

# @zotlit/docs

## Commands

- `pnpm --filter @zotlit/docs deploy:beta` — build and deploy Pre-release Docs with `--mode beta`. The mode picks the line at **build** time, so the beta line needs its own build. Production deploys from `stable` alone.

## Content pipeline

- **Collections:** Keep compile-time imports inside macro arguments so the transform removes them from app modules.
- **Dates:** This workerd app uses native `Date` in its date helpers, RSS feed, and git-date consumers; keep those runtime boundaries when changing date handling.

## Routing

- **Outside APIs:** a server function reads one only through `cached(key, freshness, fetcher)` in [`src/lib/swr-cache.ts`](src/lib/swr-cache.ts), the one file the `fetch` ban exempts: it keeps the last good answer up to 7 days in the Workers Cache, answers a stale one at once while `waitUntil` refreshes it, and falls back to an older one when a fetch fails.

## Styling

- **Toasts:** Use `toast.add()` from [`src/components/ui/toast.tsx`](src/components/ui/toast.tsx) for transient action feedback (save, download, copy, disconnect, and completed edits). The root shell mounts `Toaster` once. Keep persistent state, errors with recovery controls, and required confirmations inline.

## Deployment

- The production Worker serves `zotlit.com` and `zotlit.aidenlx.site`, which redirects to `zotlit.com`; a deploy replaces the Worker's custom domains with the list in the config.
- **Media store:** the docs images (the `.webp` screenshots, stills and posters under `/img`) and the recordings' videos (the H.264 `.mp4` clips under `/img/learn` and `/img/landing`) load from the R2 bucket `zotlit-docs-media` on its custom domain `https://media.zotlit.com`, which serves byte ranges as Safari needs. [`scripts/upload-media.ts`](scripts/upload-media.ts) `--help` gives the upload's bucket, headers and credentials.
  - **Add or replace an image:** save the `.webp` under `public/img/<collection>/` and run `pnpm --filter @zotlit/docs upload:media` with the R2 credentials that `--help` names. The run records the file in `media.json` and uploads each key the bucket lacks. Commit `media.json` with the page that shows the image. The old object stays in the bucket.
  - **Add or replace a clip:** commit the new `.mp4` at one of those paths, with the `media.json` that `pnpm --filter @zotlit/docs upload:media --dry-run` records, and merge it: Pre-release Docs gets it on the merge into `next`, production on the merge into `stable` that holds it. A new landing case also turns on its player in `CLIPS` ([`src/components/landing/workflow.tsx`](src/components/landing/workflow.tsx)). Both deploy workflows set the origin and run `pnpm --filter @zotlit/docs upload:media` between the build and the Worker upload, which uploads every key the bucket lacks, so the new key is in the bucket before a live page names it. A failed upload stops the job before the deploy, and the live pages keep their old keys. The old object stays in the bucket.
  - **Check an upload:** the clip is live when the workflow's Upload media step prints its new key as `uploaded` or `present` (`gh run view <run-id> --log`) and `https://media.zotlit.com/<key>` answers a `Range: bytes=0-99` GET with `206` and `Content-Range`; a key the bucket lacks answers `404`. An image is live when `https://media.zotlit.com/<key>` answers `200` with `Content-Type: image/webp`. Before you push, `pnpm --filter @zotlit/docs upload:media --dry-run` lists the keys your checkout makes, `missing` or `present`, or `not checked` without credentials; run `git lfs pull` first and find the new clip's key in that list, since a file still a Git LFS pointer is left out.
  - **Credentials:** the step reads three repository secrets; `--help` names them and the token's scope. A `HEAD <key> answered 403` or a `Set R2_…` error means those secrets need the maintainer: once they are fixed, run the workflow again from its `workflow_dispatch` trigger. Each change to the token, the bucket or its domain, deleting objects included, needs the maintainer's approval first.
- Five settings live in the Cloudflare dashboard rather than in `cloudflare.config.ts`, and survive a deploy: each Worker route is set to **fail open**, so a Worker outage falls through instead of erroring; **AI Crawl Control** blocks the abusive crawler operators; one **WAF rate-limit rule** covers the HTML page paths; **Web Analytics** is enabled for the site token the build reads; and **Image Transformations** is enabled for the `zotlit.com` zone.

## Content and writing docs

Give any heading that is a deep-link target (linked from another page, a changelog entry, or an issue reply as `/path#anchor`) a stable custom anchor via fumadocs' `[#slug]` syntax, e.g. `## Section title [#bulk]`. The auto-generated slug tracks the heading text, so rewording it silently breaks inbound links; a short custom id does not. Reference: https://www.fumadocs.dev/docs/markdown#toc-settings

When a heading that was a link target goes, keep its old anchor with an empty `<span id="old-id" />` at the start of the paragraph or list item that now holds its content; the live heading ids stay as they are. For content inside an `<Accordion>`, put the span just before that `<Accordion>`, inside `<Accordions>`, with `data-accordion-value` set to the accordion's title: the reader lands on its header, and `<Accordions>` opens it once the page runs. The Markdown edition drops these spans.

**Images:** Render JSX images through [`DocsImage`](src/components/docs-image.tsx) or `@unpic/react`. Put screenshots in the media store as `.webp` (see Media store), reference them with root-relative `/img/...` paths, and convert source images with `cwebp`. [`remark-media-images.ts`](src/lib/remark-media-images.ts), set in [`source.config.ts`](source.config.ts), gives each Markdown image its size from `media.json`, or from the file when the record lacks it.
