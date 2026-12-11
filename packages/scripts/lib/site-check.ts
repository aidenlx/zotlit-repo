import { Result, Schema } from "effect";
import { gt } from "semver";

import { bodySection } from "#try-section";

export const SITE_HEADING = "网站";

const MANIFEST_PATH = "/site-manifest.json";
export const BETA_MANIFEST_URL = `https://beta.zotlit.com${MANIFEST_PATH}`;
export const PRODUCTION_MANIFEST_URL = `https://zotlit.com${MANIFEST_PATH}`;
const PREVIEW_HOST = "zotlit-docs-beta.aiden-lx.workers.dev";

// The SiteManifest interface of zotlit-site src/lib/site-manifest.ts, copied by ADR 0009.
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
      `${url} is not a site manifest that this check can read: ${manifest.failure.message}. Compare SiteManifest in zotlit-site src/lib/site-manifest.ts with packages/scripts/lib/site-check.ts.`,
    );
  }
  return manifest.success;
}

// Cloudflare names the Preview of a branch by its slug: lower case, each run of other characters as one "-".
export const previewManifestUrl = (branch: string): string =>
  `https://${branch
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")}-${PREVIEW_HOST}${MANIFEST_PATH}`;

interface ContractNames {
  readonly types: Readonly<
    Record<
      string,
      {
        readonly kind: string;
        readonly members?: readonly { readonly name: string }[];
        readonly options?: readonly {
          readonly kind: string;
          readonly members?: readonly { readonly name: string }[];
          readonly value?: unknown;
        }[];
      }
    >
  >;
  readonly itemTypes: Readonly<Record<string, readonly string[]>>;
}

// The path format of templateFieldPaths in zotlit-site src/lib/template-contract/field-paths.ts, copied by ADR 0009.
export function templateFieldNames(ir: ContractNames): string[] {
  return [
    ...Object.entries(ir.types).flatMap(([name, type]) => {
      const objects =
        type.kind === "object"
          ? [type]
          : (type.options ?? []).filter((option) => option.kind === "object");
      return [
        ...objects.flatMap(({ members = [] }) =>
          members.map((member) => `${name}.${member.name}`),
        ),
        ...(type.options ?? [])
          .filter((option) => option.kind === "literal")
          .map((option) => `${name}=${String(option.value)}`),
      ];
    }),
    ...Object.entries(ir.itemTypes).flatMap(([itemType, fields]) =>
      fields.map((field) => `itemTypes.${itemType}.${field}`),
    ),
  ];
}

interface QueryVocabulary {
  readonly functions: readonly { readonly name: string }[];
  readonly methods: readonly { readonly on: string; readonly name: string }[];
  readonly properties: readonly {
    readonly on: string;
    readonly name: string;
  }[];
  readonly types: readonly string[];
}

// referenceNames of zotlit-site src/lib/query-functions/reference.ts, copied by ADR 0009.
export function queryFunctionNames(vocabulary: QueryVocabulary): string[] {
  const receivers = ["any", ...vocabulary.types];
  return [
    ...vocabulary.functions.map(({ name }) => `${name}()`),
    ...vocabulary.methods
      .filter(({ on }) => receivers.includes(on))
      .map(({ on, name }) => `${on}.${name}()`),
    ...vocabulary.properties
      .filter(({ on }) => vocabulary.types.includes(on))
      .map(({ on, name }) => `${on}.${name}`),
  ];
}

const NAME_KINDS = [
  { key: "messages", noun: "message key", source: "messages/*.json" },
  {
    key: "templateFields",
    noun: "template field",
    source: "packages/db/src/contract/generated/ir.json",
  },
  {
    key: "queryFunctions",
    noun: "query function",
    source: "packages/item-query/generated/query.schema.json",
  },
  { key: "skills", noun: "skill", source: "skills/<name>/SKILL.md" },
] as const;

export type ProductNames = Readonly<
  Record<(typeof NAME_KINDS)[number]["key"], ReadonlySet<string>>
>;

export interface ManifestRead {
  readonly url: string;
  readonly manifest: SiteManifest;
}

export type ManifestSource =
  | ({ readonly kind: "line" } & ManifestRead)
  | ({ readonly kind: "pair"; readonly line: ManifestRead } & ManifestRead);

export interface SiteCheckInput {
  readonly branch: string;
  readonly source: ManifestSource;
  readonly head: ProductNames;
  readonly interfaceFiles: readonly string[];
  readonly body: string;
  readonly pluginVersion: { readonly base: string; readonly head: string };
}

const describe = ({ url, manifest: { site, product } }: ManifestRead) =>
  `${url} (site ${site.branch ?? "detached HEAD"} ${site.commit}, product ${product.branch ?? "detached HEAD"} ${product.commit})`;

export function sourceLines(source: ManifestSource): string[] {
  return source.kind === "pair"
    ? [
        `Site manifest of the pair: ${describe(source)}`,
        `Site manifest of the line: ${describe(source.line)}`,
      ]
    : [`Site manifest of the line: ${describe(source)}`];
}

export function checkSite(input: SiteCheckInput): string[] {
  const { branch, source, head, interfaceFiles, body, pluginVersion } = input;
  const { manifest } = source;
  const pair = `a branch named ${branch} in zotlit-site`;
  const failures = NAME_KINDS.flatMap(({ key, noun, source: file }) =>
    manifest[key]
      .filter((name) => !head[key].has(name))
      .map(
        (name) =>
          `The site reads the ${noun} ${name}, and the head has no such name in ${file}. Keep the name, or push ${pair} that stops reading it and run this check again after its Preview build.`,
      ),
  );
  const pairChangesContent =
    source.kind === "pair" &&
    manifest.contentDigest !== source.line.manifest.contentDigest;
  if (
    interfaceFiles.length > 0 &&
    !pairChangesContent &&
    bodySection(body, SITE_HEADING) === undefined
  ) {
    failures.push(
      `The pull request changes interface files, and no paired site branch changes the site content. Either push ${pair} that changes content/ and run this check again after its Preview build, or add a "## ${SITE_HEADING}" section to the description that tells why the site needs no change.\n  ${interfaceFiles.slice(0, 10).join("\n  ")}`,
    );
  }
  const { base, head: version } = pluginVersion;
  if (gt(version, base) && !manifest.changelog.includes(version)) {
    failures.push(
      `The pull request raises the version of the Obsidian plugin from ${base} to ${version}, and the site has no changelog page for ${version}. Push ${pair} with content/changelog/${version}.mdx and its zh-CN page (the changelog-entry skill), and run this check again after its Preview build.`,
    );
  }
  return failures;
}
