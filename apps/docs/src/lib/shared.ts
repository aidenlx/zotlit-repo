import { DateTime, Schema, SchemaGetter } from "effect";

import {
  RELEASE_REPOSITORY,
  SOURCE_BRANCH,
  SOURCE_REPOSITORY,
} from "@zotlit/config/repositories";

import type { SiteLocale } from "./i18n.ts";

export const appName = "ZotLit";
export type DocsLine = "beta" | "production";
export const baseURL = "https://zotlit.com";
export const docsRoute = "/docs";
export const changelogRoute = "/changelog";
export const changelogFeedRoute = `${changelogRoute}/rss.xml`;
export const blogRoute = "/blog";
export const learnRoute = "/learn";

const [releaseOwner, releaseName] = RELEASE_REPOSITORY.split("/") as [
  string,
  string,
];

export const gitConfig = {
  user: releaseOwner,
  repo: releaseName,
  branch: "main",
};

export function docsPageTitle(data: { title: string; searchTitle?: string }) {
  return data.searchTitle ?? data.title;
}

export function markdownEditionHeaders(pagePath: string) {
  return {
    "X-Robots-Tag": "noindex",
    Link: `<${baseURL}${pagePath}>; rel="canonical"`,
  };
}

export const repoSlug = RELEASE_REPOSITORY;

export const repoUrl = `https://github.com/${repoSlug}`;

export const sourceRepoUrl = `https://github.com/${SOURCE_REPOSITORY}`;
export const sourceBlobUrl = `${sourceRepoUrl}/blob/${SOURCE_BRANCH}`;

export const discordInviteCode = "CpVTHcReAe";

export const forumUrl = "https://forum.zotlit.com/";

export const zotlitLegacyUrl = "https://v1.zotlit.com";
export const zotlitBetaUrl = "https://beta.zotlit.com";

export const ogTypes = [
  "home",
  "community",
  "blog",
  "changelog",
  "docs",
  "learn",
] as const;
export type OgType = (typeof ogTypes)[number];

export const OG_IMAGE_ROOT = "/og/";

export function ogImageUrl(
  type: OgType,
  { slugs = [], locale = "en" }: { slugs?: string[]; locale?: SiteLocale } = {},
) {
  const edition = locale === "zh-CN" ? ["zh-CN"] : [];
  return `${OG_IMAGE_ROOT}${[...edition, type, ...slugs, "image.webp"].join("/")}`;
}

const isoDay = /^\d{4}-(?:0[1-9]|1[0-2])-(?:[12]\d|0[1-9]|3[01])$/u;
const isoDayMessage = "Expected a date in YYYY-MM-DD form";

export const publishedOn = Schema.Union([
  Schema.String,
  Schema.Date.annotate({ message: isoDayMessage }),
])
  .check(
    Schema.makeFilter(
      (val) => typeof val !== "string" || isoDay.test(val) || isoDayMessage,
    ),
  )
  .pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform((val) =>
        typeof val === "string"
          ? val
          : DateTime.formatIsoDateUtc(DateTime.fromDateUnsafe(val)),
      ),
      encode: SchemaGetter.transform((day: string) => day),
    }),
  );

export function currentYear() {
  return Temporal.Now.plainDateISO().year;
}

function utcMidnight(isoDay: string) {
  return Temporal.PlainDate.from(isoDay).toZonedDateTime("UTC")
    .epochMilliseconds;
}

export function formatReleaseDate(
  isoDay: string,
  { locale = "en" }: { locale?: string } = {},
) {
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(utcMidnight(isoDay));
}

export function formatReleaseInstant(
  iso: string,
  { locale = "en" }: { locale?: string } = {},
) {
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(Temporal.Instant.from(iso).epochMilliseconds);
}

export function formatDayInReaderLocale(isoDay: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: "UTC" }).format(
    utcMidnight(isoDay),
  );
}
