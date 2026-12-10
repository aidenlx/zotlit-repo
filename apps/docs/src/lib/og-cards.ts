import { Effect, Schema } from "effect";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Messages = typeof import("#paraglide/messages.js");
import { formatReleaseDate } from "./browser-dates.ts";
import type { ContentEntry } from "./content-scan.ts";
import { scanContent } from "./content-scan.ts";
import type { SiteLocale } from "./i18n.ts";
import { chineseCatalogPages } from "./i18n.ts";
import type { CardProps } from "./og-card.tsx";
import type { OgType } from "./shared.ts";
import { baseURL, docsPageTitle, ogImageUrl, publishedOn } from "./shared.ts";

const docsCard = Schema.Struct({
  title: Schema.String,
  searchTitle: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});

const blogCard = Schema.Struct({
  title: Schema.String,
  description: Schema.optional(Schema.String),
  author: Schema.String.pipe(
    Schema.withDecodingDefault(Effect.succeed("aidenlx")),
  ),
  date: publishedOn,
});

const changelogCard = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  version: Schema.String,
  date: publishedOn,
});

const lessonCard = Schema.Struct({
  title: Schema.String,
  description: Schema.String,
  lesson: Schema.Finite,
  minutes: Schema.Finite,
  steps: Schema.Array(Schema.Unknown),
});

function editionSite(locale: SiteLocale): string {
  return locale === "zh-CN" ? `${baseURL}/zh-CN` : baseURL;
}

function landingCards(m: Messages, locale: SiteLocale): [OgType, CardProps][] {
  const o = { locale };
  const site = editionSite(locale);
  return [
    [
      "home",
      {
        hero: true,
        kind: m.docs_og_home_kind({}, o),
        title: "ZotLit",
        description: m.docs_og_home_description({}, o),
        meta: site,
      },
    ],
    [
      "community",
      {
        kind: m.docs_nav_community({}, o),
        title: m.docs_og_community_title({}, o),
        description: m.docs_og_community_description({}, o),
        meta: `${site}/community`,
      },
    ],
    [
      "learn",
      {
        kind: m.docs_nav_learn({}, o),
        title: m.docs_learn_title({}, o),
        description: m.docs_learn_description({}, o),
        meta: `${site}/learn`,
      },
    ],
    [
      "blog",
      {
        kind: m.docs_nav_blog({}, o),
        title: m.docs_og_blog_title({}, o),
        description: m.docs_og_blog_description({}, o),
        meta: `${site}/blog`,
      },
    ],
    [
      "changelog",
      {
        kind: m.docs_nav_changelog({}, o),
        title: m.docs_nav_changelog({}, o),
        description: m.docs_og_changelog_description({}, o),
        meta: `${site}/changelog`,
      },
    ],
  ];
}

const chineseLandingTypes = new Set<OgType>(
  chineseCatalogPages.map(
    (path) => (path === "/" ? "home" : path.slice(1)) as OgType,
  ),
);

function cardsOf<S extends Schema.Decoder<unknown>>(
  type: OgType,
  entries: ContentEntry[],
  read: {
    locale: SiteLocale;
    schema: S;
    toCard: (data: S["Type"]) => CardProps;
  },
): [string, CardProps][] {
  return entries.map((entry) => [
    ogImageUrl(type, { slugs: entry.slugs, locale: read.locale }),
    read.toCard(Schema.decodeUnknownSync(read.schema)(entry.frontmatter)),
  ]);
}

function editionCards(
  m: Messages,
  packageRoot: string,
  locale: SiteLocale,
): [string, CardProps][] {
  const o = { locale };
  const content = scanContent(packageRoot, { locale });
  const landings = landingCards(m, locale).filter(
    ([type]) => locale === "en" || chineseLandingTypes.has(type),
  );
  return [
    ...landings.map(([type, card]): [string, CardProps] => [
      ogImageUrl(type, { locale }),
      card,
    ]),
    ...cardsOf("docs", content.docs, {
      locale,
      schema: docsCard,
      toCard: (page) => ({
        kind: m.docs_og_documentation_kind({}, o),
        title: docsPageTitle(page),
        description: page.description,
        meta: editionSite(locale),
      }),
    }),
    ...cardsOf("blog", content.blog, {
      locale,
      schema: blogCard,
      toCard: (post) => ({
        kind: m.docs_nav_blog({}, o),
        title: post.title,
        description: post.description,
        meta: `${post.author} · ${formatReleaseDate(post.date, o)}`,
      }),
    }),
    ...cardsOf("changelog", content.changelog, {
      locale,
      schema: changelogCard,
      toCard: (release) => ({
        kind: m.docs_nav_changelog({}, o),
        title: release.title ?? `v${release.version}`,
        description: release.description,
        meta: `v${release.version} · ${formatReleaseDate(release.date, o)}`,
      }),
    }),
    ...cardsOf("learn", content.learn, {
      locale,
      schema: lessonCard,
      toCard: (lesson) => ({
        kind: m.docs_learn_lesson_number({ number: lesson.lesson }, o),
        title: lesson.title,
        description: lesson.description,
        meta: m.docs_learn_course_meta(
          { minutes: lesson.minutes, steps: lesson.steps.length },
          o,
        ),
      }),
    }),
  ];
}

function isMessages(value: unknown): value is Messages {
  return (
    typeof value === "object" && value !== null && "docs_learn_title" in value
  );
}

export async function ogCards(
  packageRoot: string,
): Promise<Map<string, CardProps>> {
  const messagesUrl = pathToFileURL(
    join(packageRoot, "src/paraglide/messages.js"),
  );
  const m: unknown = await import(messagesUrl.href);
  if (!isMessages(m)) throw new Error(`No messages in ${messagesUrl.href}`);
  return new Map<string, CardProps>([
    ...editionCards(m, packageRoot, "en"),
    ...editionCards(m, packageRoot, "zh-CN"),
  ]);
}
