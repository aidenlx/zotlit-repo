import { createFileRoute } from "@tanstack/react-router";

import {
  DocsPageView,
  docsPageHead,
  loadDocsPage,
} from "#components/docs-page.tsx";

export const Route = createFileRoute("/docs/")({
  component: DocsIndex,
  loader: ({ context }) => loadDocsPage("", context.queryClient),
  head: ({ loaderData }) => docsPageHead(loaderData),
});

function DocsIndex() {
  const page = Route.useLoaderData();
  return (
    <DocsPageView
      path={page.path}
      needsReleaseSnapshot={page.needsReleaseSnapshot}
      githubUrl={page.githubUrl}
      markdownUrl={page.markdownUrl}
    />
  );
}
