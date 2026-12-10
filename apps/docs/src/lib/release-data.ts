import type { Freshness } from "#lib/swr-cache.ts";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { gt, rcompare, valid } from "semver";

import type { ReleaseChannel } from "./github-releases.ts";
import { assetUrl, tagUrl } from "./github-releases.ts";
import { gitConfig, repoSlug } from "./shared.ts";

import { cached } from "#lib/swr-cache.ts";
import * as m from "#paraglide/messages.js";

const ZOTERO_ADDON_ID = "zotlit@aidenlx.site";

const API_HOST = "api.github.com";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const githubFreshness: Freshness = {
  freshMs: HOUR,
  staleMs: 24 * HOUR,
  timeoutMs: 5_000,
};

// The comparison of the channels needs valid SemVer.
const versionSchema = Schema.String.check(
  Schema.makeFilter((version: string) => valid(version) !== null),
);

const releasesSchema = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    prerelease: Schema.Boolean,
    published_at: Schema.NullOr(Schema.String),
  }),
);

type GhReleases = typeof releasesSchema.Type;

const pluginManifestSchema = Schema.Struct({
  version: versionSchema,
  minAppVersion: Schema.String,
  isDesktopOnly: Schema.optional(Schema.Boolean),
});

const companionUpdateSchema = Schema.Struct({
  version: versionSchema,
  applications: Schema.Struct({
    zotero: Schema.Struct({
      strict_min_version: Schema.String,
      strict_max_version: Schema.optional(Schema.String),
    }),
  }),
});

const companionManifestSchema = Schema.Struct({
  addons: Schema.Struct({
    [ZOTERO_ADDON_ID]: Schema.optional(
      Schema.Struct({ updates: Schema.Array(companionUpdateSchema) }),
    ),
  }),
});

const repoSchema = Schema.Struct({ stargazers_count: Schema.Finite });
const pluginStatsSchema = Schema.Struct({
  [gitConfig.repo]: Schema.optional(
    Schema.Struct({ downloads: Schema.Finite }),
  ),
});

// Only the API host gets the GitHub token: raw files, and assets that redirect to
// storage, use unauthenticated requests.
function isApiRequest(url: string) {
  return new URL(url).host === API_HOST;
}

/**
 * `null` when the lookup fails or the shape does not match, so that only the facts
 * of that response are left out. Accepted limit: the check is for a whole
 * response, so one malformed entry drops the whole release list, and with it the
 * release dates and the Obsidian pre-release ledger.
 */
function fetchJson<S extends Schema.Decoder<unknown>>(
  url: string,
  schema: S,
): Promise<S["Type"] | null> {
  return cached(url, githubFreshness, async (fetch) => {
    const response = await fetch(url, {
      headers: {
        "user-agent": `${gitConfig.user}-${gitConfig.repo}-docs`,
        ...(env.GITHUB_TOKEN &&
          isApiRequest(url) && {
            authorization: `Bearer ${env.GITHUB_TOKEN}`,
          }),
      },
    });
    if (!response.ok) return null;
    return Option.getOrNull(
      Schema.decodeUnknownOption(schema)(await response.json()),
    );
  });
}

function getReleases() {
  return fetchJson(
    `https://api.github.com/repos/${repoSlug}/releases?per_page=30`,
    releasesSchema,
  );
}

// The highest version, not the first release that GitHub lists: a tag that is cut
// again changes the creation order.
function newestRelease(releases: GhReleases, channel: ReleaseChannel) {
  return (
    releases
      .filter(
        (release) =>
          !release.draft &&
          release.prerelease === (channel === "pre-release") &&
          valid(release.tag_name) !== null,
      )
      .sort((a, b) => rcompare(a.tag_name, b.tag_name))
      .at(0) ?? null
  );
}

function isDormant(preRelease: string, stable: string | null) {
  return stable !== null && !gt(preRelease, stable);
}

async function getCompanion(channel: ReleaseChannel) {
  const manifest = await fetchJson(
    assetUrl(
      "zotero-release",
      channel === "pre-release" ? "update-beta.json" : "update.json",
    ),
    companionManifestSchema,
  );
  const update = manifest?.addons[ZOTERO_ADDON_ID]?.updates.at(-1);
  if (!update) return null;

  const { version } = update;
  const { strict_min_version, strict_max_version } = update.applications.zotero;
  return {
    version,
    tag: `zt-${version}`,
    xpiUrl: assetUrl(`zt-${version}`, `zotlit-zotero-${version}.xpi`),
    minVersion: strict_min_version,
    maxVersion: strict_max_version,
  };
}

function formatZoteroRange(min: string, max?: string): string {
  if (!max || max === "*")
    return m.docs_zotero_minimum_version({ version: min });
  if (max.endsWith(".*")) {
    const line = max.slice(0, -2);
    return min === `${line}.0`
      ? `Zotero ${line}.x`
      : `Zotero ${min} – ${line}.x`;
  }
  return min === max ? `Zotero ${min}` : `Zotero ${min} – ${max}`;
}

export interface LedgerEntry {
  version: string;
  notesUrl: string;
  publishedAt?: string;
  requires: string;
  note?: string;
}

export interface LedgerEmpty {
  empty: "not yet released" | "no pre-release available";
}

export type Ledger = LedgerEntry | LedgerEmpty | null;

export interface CompanionDownload {
  version: string;
  xpiUrl: string;
}

export interface ReleaseSnapshot {
  obsidian: Record<ReleaseChannel, Ledger>;
  zotero: Record<ReleaseChannel, Ledger>;
  companion: Record<ReleaseChannel, CompanionDownload | null>;
}

const dormant: LedgerEmpty = { empty: "no pre-release available" };

export async function getReleaseSnapshot(): Promise<ReleaseSnapshot> {
  const [releases, stableManifest, companionStable, companionPreRelease] =
    await Promise.all([
      getReleases(),
      fetchJson(
        `https://raw.githubusercontent.com/${repoSlug}/${gitConfig.branch}/manifest.json`,
        pluginManifestSchema,
      ),
      getCompanion("stable"),
      getCompanion("pre-release"),
    ]);

  const publishedAt = (tag: string) =>
    releases?.find((release) => release.tag_name === tag)?.published_at ??
    undefined;

  const obsidianStable: Ledger = stableManifest && {
    version: stableManifest.version,
    notesUrl: tagUrl(stableManifest.version),
    publishedAt: publishedAt(stableManifest.version),
    requires: `Obsidian ≥ ${stableManifest.minAppVersion}`,
    note: stableManifest.isDesktopOnly
      ? m.docs_release_desktop_only()
      : undefined,
  };

  const companionLedger = (channel: ReleaseChannel): Ledger => {
    const companion =
      channel === "pre-release" ? companionPreRelease : companionStable;
    if (channel === "pre-release") {
      if (
        !companion ||
        isDormant(companion.version, companionStable?.version ?? null)
      ) {
        return dormant;
      }
    }
    if (!companion) return { empty: "not yet released" };
    return {
      version: companion.version,
      notesUrl: tagUrl(companion.tag),
      publishedAt: publishedAt(companion.tag),
      requires: formatZoteroRange(companion.minVersion, companion.maxVersion),
    };
  };

  return {
    obsidian: {
      stable: obsidianStable,
      "pre-release": await getObsidianPreRelease(
        releases,
        stableManifest?.version ?? null,
      ),
    },
    zotero: {
      stable: companionLedger("stable"),
      "pre-release": companionLedger("pre-release"),
    },
    companion: {
      stable: companionStable,
      "pre-release": companionPreRelease,
    },
  };
}

async function getObsidianPreRelease(
  releases: GhReleases | null,
  stableVersion: string | null,
): Promise<Ledger> {
  if (!releases) return null;
  const release = newestRelease(releases, "pre-release");
  if (!release || isDormant(release.tag_name, stableVersion)) return dormant;

  const manifest = await fetchJson(
    assetUrl(release.tag_name, "manifest.json"),
    pluginManifestSchema,
  );
  if (!manifest) return null;
  return {
    version: manifest.version,
    notesUrl: tagUrl(release.tag_name),
    publishedAt: release.published_at ?? undefined,
    requires: `Obsidian ≥ ${manifest.minAppVersion}`,
    note: manifest.isDesktopOnly ? m.docs_release_desktop_only() : undefined,
  };
}

export interface RepoStats {
  stars: number | null;
  downloads: number | null;
}

/** Two lookups, so that a missing count cannot take the repository link away. */
export async function getRepoStats(): Promise<RepoStats> {
  const [repo, plugins] = await Promise.all([
    fetchJson(`https://api.github.com/repos/${repoSlug}`, repoSchema),
    fetchJson(
      "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugin-stats.json",
      pluginStatsSchema,
    ),
  ]);

  return {
    stars: repo?.stargazers_count ?? null,
    downloads: plugins?.[gitConfig.repo]?.downloads ?? null,
  };
}
