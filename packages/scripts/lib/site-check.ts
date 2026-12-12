import type { ManifestRead, ManifestSource } from "#site-manifest";
import type { ChangedFile } from "#try-section";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { gt } from "semver";

import { bodySection, interactionFiles } from "#try-section";

export const SITE_HEADING = "网站";

/** The theme-hooks reference of the site lists each name of this registry. */
export const THEME_REGISTRY = "packages/plugin-kernel/src/theme-hooks.ts";

export function siteInterfaceFiles(files: readonly ChangedFile[]): string[] {
  return [
    ...interactionFiles(files),
    ...files
      .map(({ filename }) => filename)
      .filter((filename) => filename === THEME_REGISTRY),
  ];
}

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

// The path format of templateFieldPaths in zotlit-site src/lib/template-contract/field-paths.ts, rebuilt from ir.json (ADR 0009).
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

const IR_PATH = "packages/db/src/contract/generated/ir.json";
const QUERY_SCHEMA_PATH = "packages/item-query/generated/query.schema.json";
const SKILL_FILES = ["SKILL.md", "agents/openai.yaml"] as const;

const NAME_KINDS = [
  {
    key: "messages",
    noun: "message key",
    source: "the Messages file of the base locale",
  },
  { key: "templateFields", noun: "template field", source: IR_PATH },
  { key: "queryFunctions", noun: "query function", source: QUERY_SCHEMA_PATH },
  {
    key: "skills",
    noun: "skill",
    source: `skills/<name>/${SKILL_FILES.join(" and ")}`,
  },
] as const;

export type ProductNames = Readonly<
  Record<(typeof NAME_KINDS)[number]["key"], ReadonlySet<string>>
>;

export async function readJsonFile<T>(
  path: string,
  missing: string,
): Promise<T> {
  const text = await readFile(path, "utf8").catch(() => undefined);
  if (text === undefined) throw new Error(`${path} is missing. ${missing}`);
  return JSON.parse(text) as T;
}

export async function readProductNames(root: string): Promise<ProductNames> {
  const read = <T>(path: string) =>
    readJsonFile<T>(
      join(root, path),
      "The site check reads it from the merge result of the pull request. Merge the base branch into the pull request branch and run the check again.",
    );
  const { baseLocale } = await read<{ baseLocale: string }>(
    "project.inlang/settings.json",
  );
  const messages = Object.keys(
    await read<object>(`messages/${baseLocale}.json`),
  ).filter((key) => !key.startsWith("$"));
  const skills: string[] = [];
  for (const entry of await readdir(join(root, "skills"), {
    withFileTypes: true,
  })) {
    const files = await Promise.all(
      SKILL_FILES.map((name) =>
        stat(join(root, "skills", entry.name, name)).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (entry.isDirectory() && files.every(Boolean)) skills.push(entry.name);
  }
  return {
    messages: new Set(messages),
    templateFields: new Set(
      templateFieldNames(await read<ContractNames>(IR_PATH)),
    ),
    queryFunctions: new Set(
      queryFunctionNames(await read<QueryVocabulary>(QUERY_SCHEMA_PATH)),
    ),
    skills: new Set(skills),
  };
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

export interface SiteCheckInput {
  readonly pairBranch: string | undefined;
  readonly source: ManifestSource;
  readonly head: ProductNames;
  readonly interfaceFiles: readonly string[];
  readonly body: string;
  readonly pluginVersion: { readonly base: string; readonly head: string };
}

export function checkSite(input: SiteCheckInput): string[] {
  const { pairBranch, source, head, interfaceFiles, body, pluginVersion } =
    input;
  const { manifest } = source;
  const pair =
    pairBranch === undefined
      ? undefined
      : `a branch named ${pairBranch} in zotlit-site`;
  const failures = NAME_KINDS.flatMap(({ key, noun, source: file }) =>
    manifest[key]
      .filter((name) => !head[key].has(name))
      .map(
        (name) =>
          `The site reads the ${noun} ${name}, and the merge result has no such name in ${file}. ${
            pair === undefined
              ? "Keep the name."
              : `Keep the name, or push ${pair} that stops reading it and run this check again after its Preview build.`
          }`,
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
    const section = `add a section "## ${SITE_HEADING}" to the description that tells why the site needs no change`;
    failures.push(
      `The pull request changes interface files, and no paired site branch changes the site content. ${
        pair === undefined
          ? `Change the site first, or ${section}.`
          : `Push ${pair} that changes content/, or ${section}. If the pair exists, wait for its Preview build and run this check again.`
      }\n  ${interfaceFiles.slice(0, 10).join("\n  ")}`,
    );
  }
  const { base, head: version } = pluginVersion;
  if (gt(version, base) && !manifest.changelog.includes(version)) {
    const page = `content/changelog/${version}.mdx and its zh-CN page (the changelog-entry skill)`;
    failures.push(
      `The pull request raises the version of the Obsidian plugin from ${base} to ${version}, and the site has no changelog page for ${version}. ${
        pair === undefined
          ? `Add ${page} to zotlit-site first.`
          : `Push ${pair} with ${page}, and run this check again after its Preview build.`
      }`,
    );
  }
  return failures;
}
