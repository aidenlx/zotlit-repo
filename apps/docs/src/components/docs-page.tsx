import type { Crumb } from "#lib/structured-data.ts";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getBreadcrumbItems } from "fumadocs-core/breadcrumb";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { use } from "react";

import { DocsLastUpdated } from "#components/docs-last-updated.tsx";
import { DocsPageFooter } from "#components/docs-page-footer.tsx";
import { getMDXComponents } from "#components/mdx.tsx";
import { RedirectNotice } from "#components/redirect-notice.tsx";
import {
  WithReleaseSnapshot,
  releaseSnapshotQuery,
} from "#components/release-snapshot.tsx";
import { docs } from "#lib/collections.ts";
import { lastCommitDay, utcDay } from "#lib/date-adapter.ts";
import { installPageSlugs } from "#lib/github-releases.ts";
import { localeInput } from "#lib/i18n.ts";
import { getPageLocaleState } from "#lib/locale-state.ts";
import { contentRouteUrl } from "#lib/markdown-routes.ts";
import { ztProse } from "#lib/prose.ts";
import { pageHead } from "#lib/seo.ts";
import {
  appName,
  docsPageTitle,
  docsRoute,
  ogImageUrl,
  sourceBlobUrl,
} from "#lib/shared.ts";
import { source } from "#lib/source.ts";
import {
  breadcrumbListSchema,
  docsArticleSchema,
  faqPageSchema,
} from "#lib/structured-data.ts";
import * as m from "#paraglide/messages.js";
import { getLocale, localizeHref } from "#paraglide/runtime.js";

export const resolveDocsPage = createServerFn({ method: "GET" })
  .validator(localeInput<{ splat: string }>())
  .handler(async ({ data: { splat, locale } }) => {
    const page = source.getPage(splat.split("/").filter(Boolean), locale);
    if (!page) throw notFound();

    const trail = getBreadcrumbItems(page.url, source.getPageTree(locale), {
      includePage: true,
    }).filter(
      (crumb): crumb is Crumb =>
        typeof crumb.name === "string" && typeof crumb.url === "string",
    );

    return {
      path: page.path,
      url: page.url,
      slugs: page.slugs,
      title: docsPageTitle(page.data),
      description: page.data.description,
      published: __FIRST_COMMIT_DAYS__[`docs/${page.path}`],
      modified: await lastCommitDay(page),
      faq: page.data.faq ?? [],
      trail,
      markdownUrl: localizeHref(
        contentRouteUrl({ section: "docs", slugs: page.slugs }),
        { locale },
      ),
      githubUrl: `${sourceBlobUrl}/apps/docs/content/docs/${page.path}`,
    };
  });

interface DocsBodyProps {
  githubUrl: string;
  markdownUrl: string;
}

function DocsPageContent({
  path,
  githubUrl,
  markdownUrl,
}: DocsBodyProps & { path: string }) {
  const page = docs.getPage(path);
  if (!page) throw notFound();
  const { toc, lastModified } = use(page.load());
  const MDX = page.body;
  return (
    <DocsPage toc={toc} full={page.full} slots={{ footer: DocsPageFooter }}>
      <DocsTitle className="font-serif text-4xl leading-display font-medium text-balance zh:leading-han-title">
        {docsPageTitle(page)}
      </DocsTitle>
      <DocsDescription className="mb-0 font-serif text-lg italic zh:leading-han-reading">
        {page.description}
      </DocsDescription>
      <div className="flex flex-row items-center gap-2 border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover markdownUrl={markdownUrl} githubUrl={githubUrl} />
      </div>
      <RedirectNotice className="mb-6" />
      <DocsBody className={ztProse}>
        <MDX components={getMDXComponents()} />
      </DocsBody>
      <DocsLastUpdated day={lastModified && utcDay(lastModified)} />
    </DocsPage>
  );
}

export async function loadDocsPage(splat: string, queryClient: QueryClient) {
  const page = await resolveDocsPage({ data: { splat, locale: getLocale() } });
  const needsReleaseSnapshot = installPageSlugs.includes(page.slugs.join("/"));
  await Promise.all([
    docs.getPage(page.path)?.preload(),
    needsReleaseSnapshot &&
      queryClient.query({ ...releaseSnapshotQuery, staleTime: "static" }),
  ]);
  return { ...page, needsReleaseSnapshot };
}

type DocsPageData = Awaited<ReturnType<typeof loadDocsPage>>;

export function docsPageHead(page: DocsPageData | undefined) {
  if (page === undefined) return {};

  const crumbs = [
    { name: appName, url: "/" },
    { name: m.docs_documentation(), url: docsRoute },
    ...page.trail,
  ];

  return pageHead({
    title: page.title,
    description: page.description,
    path: page.url,
    card: {
      type: "docs",
      slugs: page.slugs,
      alt: m.docs_documentation_card_alt({ title: page.title }),
    },
    schemas: [
      docsArticleSchema({
        title: page.title,
        description: page.description,
        published: page.published,
        modified: page.modified,
        url: page.url,
        image: ogImageUrl("docs", {
          slugs: page.slugs,
          locale: getPageLocaleState(page.url, getLocale()).contentLocale,
        }),
      }),
      ...(page.faq.length > 0
        ? [faqPageSchema({ url: page.url, entries: page.faq })]
        : []),
      ...(page.trail.length > 0 ? [breadcrumbListSchema(crumbs)] : []),
    ],
  });
}

export function DocsPageView({
  path,
  needsReleaseSnapshot,
  githubUrl,
  markdownUrl,
}: DocsBodyProps & {
  path: string;
  needsReleaseSnapshot: boolean;
}) {
  return (
    <WithReleaseSnapshot needsReleaseSnapshot={needsReleaseSnapshot}>
      <DocsPageContent
        path={path}
        githubUrl={githubUrl}
        markdownUrl={markdownUrl}
      />
    </WithReleaseSnapshot>
  );
}
