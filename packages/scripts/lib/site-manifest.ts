import { Result, Schema } from "effect";

import { SITE_HEADING } from "#site-check";

const MANIFEST_PATH = "/site-manifest.json";
export const BETA_MANIFEST_URL = `https://beta.zotlit.com${MANIFEST_PATH}`;
export const PRODUCTION_MANIFEST_URL = `https://zotlit.com${MANIFEST_PATH}`;
const PREVIEW_LABEL_SUFFIX = "-zotlit-docs-beta";
const PREVIEW_DOMAIN = "aiden-lx.workers.dev";
const MAX_DNS_LABEL = 63;
const PROMOTION_PREFIX = "promote/";

// The SiteManifest interface of zotlit-site src/lib/site-manifest.ts, as an Effect Schema (ADR 0009).
const Commit = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  commit: Schema.String,
});
const Names = Schema.Array(Schema.String);
const SiteManifestSchema = Schema.Struct({
  schema: Schema.Literal(1),
  site: Commit,
  product: Commit,
  messages: Names,
  templateFields: Names,
  queryFunctions: Names,
  skills: Names,
  changelog: Names,
  contentDigest: Schema.String,
});
export type SiteManifest = typeof SiteManifestSchema.Type;

export function decodeSiteManifest(json: unknown, url: string): SiteManifest {
  const manifest = Schema.decodeUnknownResult(SiteManifestSchema)(json);
  if (Result.isFailure(manifest)) {
    throw new Error(
      `${url} is not a site manifest that this check can read: ${manifest.failure.message}. Compare SiteManifest in zotlit-site src/lib/site-manifest.ts with packages/scripts/lib/site-manifest.ts.`,
    );
  }
  return manifest.success;
}

export type PreviewAddress =
  | { readonly url: string }
  | { readonly reason: string };

export function previewAddress(branch: string): PreviewAddress {
  const slug = branch
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  if (slug === "")
    return {
      reason: `The branch name ${branch} has no letter or digit, so it has no Preview address.`,
    };
  const label = `${slug}${PREVIEW_LABEL_SUFFIX}`;
  if (label.length > MAX_DNS_LABEL)
    return {
      reason: `The Preview host name ${label} of the branch is longer than ${MAX_DNS_LABEL} characters, so the check cannot find a Preview of ${branch}.`,
    };
  return { url: `https://${label}.${PREVIEW_DOMAIN}${MANIFEST_PATH}` };
}

export interface ManifestRead {
  readonly url: string;
  readonly manifest: SiteManifest;
}

export interface ManifestFetch {
  readonly fetch: (
    url: string,
    init: { readonly signal: AbortSignal },
  ) => Promise<Response>;
  readonly attempts: number;
  readonly retryDelayMs: number;
  readonly timeoutMs: number;
}

export const LIVE_FETCH: ManifestFetch = {
  fetch: (url, init) => fetch(url, init),
  attempts: 4,
  retryDelayMs: 5000,
  timeoutMs: 15_000,
};

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.name}: ${error.message}${cause}`;
}

type Answer =
  | { readonly kind: "error"; readonly text: string }
  | {
      readonly kind: "response";
      readonly status: number;
      readonly contentType: string | null;
      readonly body: string;
    };

async function ask(url: string, options: ManifestFetch): Promise<Answer> {
  try {
    const response = await options.fetch(url, {
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    return {
      kind: "response",
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: response.ok ? await response.text() : "",
    };
  } catch (error) {
    return { kind: "error", text: errorText(error) };
  }
}

function parseJson(body: string): { readonly json: unknown } | undefined {
  try {
    return { json: JSON.parse(body) as unknown };
  } catch {
    return undefined;
  }
}

export async function fetchManifest(
  url: string,
  options: ManifestFetch,
): Promise<ManifestRead | undefined> {
  let last = "";
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    if (attempt > 1)
      await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs));
    const answer = await ask(url, options);
    if (answer.kind === "error") {
      last = `no answer: ${answer.text}`;
      continue;
    }
    if (answer.status === 404) return undefined;
    if (answer.status < 200 || answer.status > 299) {
      last = `HTTP ${answer.status}`;
      continue;
    }
    const parsed = parseJson(answer.body);
    if (parsed === undefined) {
      last = `HTTP ${answer.status} with a body that is not JSON (content type ${answer.contentType ?? "none"})`;
      continue;
    }
    return { url, manifest: decodeSiteManifest(parsed.json, url) };
  }
  throw new Error(
    `${url} gave no site manifest in ${options.attempts} attempts.\n  Last answer: ${last}.\n  Run this check again when the site answers.`,
  );
}

export type ManifestSource =
  | ({ readonly kind: "line" } & ManifestRead)
  | ({ readonly kind: "pair"; readonly line: ManifestRead } & ManifestRead);

export interface SourceRequest {
  readonly base: "next" | "stable";
  readonly branch: string;
  readonly fork: boolean;
}

export interface SourceChoice {
  readonly source: ManifestSource;
  readonly pairBranch: string | undefined;
  readonly notes: readonly string[];
}

export async function chooseManifestSource(
  { base, branch, fork }: SourceRequest,
  read: (url: string) => Promise<ManifestRead | undefined>,
): Promise<SourceChoice> {
  const site = async (url: string, siteBranch: string) => {
    const manifest = await read(url);
    if (manifest === undefined)
      throw new Error(
        `${url} answered 404. ${new URL(url).host} must serve the site manifest of zotlit-site ${siteBranch}.`,
      );
    return manifest;
  };
  if (base === "stable") {
    const line = await site(PRODUCTION_MANIFEST_URL, "stable");
    if (fork || !branch.startsWith(PROMOTION_PREFIX))
      return {
        source: { kind: "line", ...line },
        pairBranch: undefined,
        notes: [
          "A pull request into stable has no pair: the check reads zotlit.com.",
        ],
      };
    return {
      source: {
        kind: "pair",
        ...(await site(BETA_MANIFEST_URL, "next")),
        line,
      },
      pairBranch: undefined,
      notes: [
        "A promotion into stable has the promotion of zotlit-site as its pair: the check reads beta.zotlit.com, which is site next built with product next.",
      ],
    };
  }
  const line = await site(BETA_MANIFEST_URL, "next");
  const onLine = (note: string, pairBranch?: string): SourceChoice => ({
    source: { kind: "line", ...line },
    pairBranch,
    notes: [note],
  });
  if (fork)
    return onLine(
      "The pull request comes from a fork, so the check looks for no pair and reads beta.",
    );
  const address = previewAddress(branch);
  if ("reason" in address)
    return onLine(`${address.reason} The check reads beta.`);
  const pair = await read(address.url);
  if (pair === undefined)
    return onLine(
      `No Preview at ${address.url}. If a pair exists, wait for its Preview build and run the check again; else push a pair or add a section ${SITE_HEADING}.`,
      branch,
    );
  if (pair.manifest.site.branch !== branch)
    return onLine(
      `The Preview at ${address.url} is of the site branch ${pair.manifest.site.branch ?? "(none)"}, not of ${branch}, so it is not a pair.`,
      branch,
    );
  return {
    source: { kind: "pair", ...pair, line },
    pairBranch: branch,
    notes: [`Pair: the Preview at ${address.url}.`],
  };
}
