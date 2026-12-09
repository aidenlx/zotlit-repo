import { chineseFile, contentSlugs } from "./content-scan.ts";

export type DocsLine = "beta" | "production";

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
}

export interface ChangedMessage {
  locale: string;
  key: string;
}

export interface PreviewPlan {
  pages: { path: string; removed: boolean }[];
  screenshots: boolean;
  unmapped: string[];
}

export const liveOrigins: Record<DocsLine, string> = {
  production: "https://zotlit.com",
  beta: "https://beta.zotlit.com",
};

const docsRoot = "apps/docs/";

const contentSections = ["docs", "changelog", "blog", "learn"] as const;

const routePages: [prefix: string, page: string][] = [
  ["src/routes/_home/index.tsx", "/"],
  ["src/routes/_home/route.tsx", "/"],
  ["src/routes/_home/community.tsx", "/community"],
  ["src/routes/_home/privacy.tsx", "/privacy"],
  ["src/routes/_home/terms.tsx", "/terms"],
  ["src/routes/_home/blog/", "/blog"],
  ["src/routes/_home/changelog/", "/changelog"],
  ["src/routes/learn/", "/learn"],
  ["src/routes/docs/", "/docs"],
  ["src/components/landing/", "/"],
];

const sharedLook = [
  "src/components/",
  "src/layouts/",
  "src/routes/__root.tsx",
  "src/styles.css",
  "src/design-tokens.css",
  "src/fonts-zh-cn.css",
  "DESIGN.md",
];

const messagePages: [prefix: string, pages: string[]][] = [
  ["docs_home_", ["/"]],
  ["docs_community_", ["/community"]],
  ["docs_privacy_", ["/privacy"]],
  ["docs_terms_", ["/terms"]],
  ["docs_policy_", ["/privacy", "/terms"]],
  ["docs_trademark_", ["/terms"]],
  ["docs_learn_", ["/learn"]],
  ["docs_blog_", ["/blog"]],
  ["docs_changelog_", ["/changelog"]],
];

function localized(locale: string, page: string): string {
  if (locale !== "zh-CN") return page;
  return page === "/" ? "/zh-CN" : `/zh-CN${page}`;
}

function contentPage(file: string): string | undefined {
  const section = contentSections.find((name) =>
    file.startsWith(`content/${name}/`),
  );
  if (!section) return undefined;
  const inSection = file.slice(`content/${section}/`.length);
  const name = inSection.split("/").at(-1) ?? "";
  if (!/\.mdx?$/.test(name) || name.startsWith("_")) return undefined;
  const page = `/${[section, ...contentSlugs(inSection)].join("/")}`;
  return localized(chineseFile.test(name) ? "zh-CN" : "en", page);
}

export function planPreview(
  files: readonly ChangedFile[],
  messages: readonly ChangedMessage[],
): PreviewPlan {
  const pages = new Map<string, boolean>();
  const add = (page: string, removed = false) =>
    pages.set(page, (pages.get(page) ?? true) && removed);
  const unmapped: string[] = [];
  let screenshots = false;

  for (const { path, status } of files) {
    if (!path.startsWith(docsRoot)) continue;
    const file = path.slice(docsRoot.length);
    const fromContent = contentPage(file);
    if (fromContent) {
      add(fromContent, status === "deleted");
      continue;
    }
    const routed = routePages.find(([prefix]) => file.startsWith(prefix));
    if (routed) {
      add(routed[1]);
      screenshots = true;
    } else if (sharedLook.some((prefix) => file.startsWith(prefix))) {
      add("/");
      screenshots = true;
    } else {
      unmapped.push(path);
    }
  }

  for (const { locale, key } of messages) {
    if (!key.startsWith("docs_")) continue;
    const mapped = messagePages.find(([prefix]) => key.startsWith(prefix));
    for (const page of mapped?.[1] ?? ["/"]) add(localized(locale, page));
    if (!mapped || mapped[1].includes("/")) screenshots = true;
  }

  return {
    pages: [...pages]
      .map(([path, removed]) => ({ path, removed }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    screenshots,
    unmapped,
  };
}

export function changedMessageKeys(
  locale: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): ChangedMessage[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort()
    .map((key) => ({ locale, key }));
}

export const previewCommentMarker = "<!-- docs-preview -->";

export function previewComment({
  plan,
  line,
  previewUrl,
  commit,
  screenshotsUrl,
}: {
  plan: PreviewPlan;
  line: DocsLine;
  previewUrl: string;
  commit: string;
  screenshotsUrl?: string;
}): string {
  const live = liveOrigins[line];
  const preview = previewUrl.replace(/\/+$/, "");
  const rows = plan.pages.map(({ path, removed }) => {
    const label = removed ? `\`${path}\` (removed)` : `\`${path}\``;
    return `| ${label} | [live](${live}${path}) | [preview](${preview}${path}) |`;
  });
  return [
    previewCommentMarker,
    "### Docs preview",
    "",
    `Preview of the ${line === "production" ? "zotlit.com" : "beta.zotlit.com"} line at ${commit}: ${preview}`,
    "",
    ...(rows.length > 0
      ? ["| Page | Live | Preview |", "| --- | --- | --- |", ...rows]
      : [
          "No page maps to the changed files. Check the preview from its home page.",
        ]),
    ...(screenshotsUrl
      ? ["", `Screenshots of the live and preview pages: ${screenshotsUrl}`]
      : []),
    ...(plan.unmapped.length > 0
      ? [
          "",
          "Changed files with no page of their own:",
          ...plan.unmapped.map((path) => `- \`${path}\``),
        ]
      : []),
    "",
  ].join("\n");
}
