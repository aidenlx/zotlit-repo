import type { ManifestRead, ManifestSource } from "#site-manifest";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { gt } from "semver";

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

function templateFieldNames(ir: ContractNames): string[] {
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

export async function readSiteNames(
  root: string,
  missing: string,
): Promise<Pick<ProductNames, "templateFields" | "queryFunctions">> {
  const read = <T>(path: string) => readJsonFile<T>(join(root, path), missing);
  return {
    templateFields: new Set(
      templateFieldNames(await read<ContractNames>(IR_PATH)),
    ),
    queryFunctions: new Set(
      queryFunctionNames(await read<QueryVocabulary>(QUERY_SCHEMA_PATH)),
    ),
  };
}

export async function readProductNames(
  root: string,
  missing: string,
): Promise<ProductNames> {
  const read = <T>(path: string) => readJsonFile<T>(join(root, path), missing);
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
    ...(await readSiteNames(root, missing)),
    skills: new Set(skills),
  };
}

const describe = ({ url, manifest: { site, product } }: ManifestRead) =>
  `${url} (site ${site.branch ?? "detached HEAD"} ${site.commit}, product ${product.commit})`;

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
  readonly base: ProductNames;
  readonly head: ProductNames;
  readonly pluginVersion: { readonly base: string; readonly head: string };
}

export interface SiteCheckResult {
  readonly failures: readonly string[];
  readonly notes: readonly string[];
}

export function checkSite(input: SiteCheckInput): SiteCheckResult {
  const { pairBranch, source, base, head, pluginVersion } = input;
  const { manifest } = source;
  const line = source.kind === "pair" ? source.line.manifest : manifest;
  const pair =
    pairBranch === undefined
      ? undefined
      : `a branch named ${pairBranch} in zotlit-site`;
  const failures: string[] = [];
  const notes: string[] = [];
  for (const { key, noun, source: file } of NAME_KINDS) {
    for (const name of manifest[key]) {
      if (head[key].has(name)) continue;
      if (!base[key].has(name)) {
        if (line[key].includes(name)) {
          notes.push(
            `The site reads the ${noun} ${name}, and the base already lacks it in ${file}, so this pull request did not remove it. If another pull request removed it, the zotlit-site pair of that pull request fixes the site.`,
          );
        } else {
          failures.push(
            `The pair reads the ${noun} ${name}, and neither the base nor the merge result has it in ${file}. Add the name to the pull request, or stop reading it in the pair and run this check again after the build of the pair.`,
          );
        }
        continue;
      }
      failures.push(
        `The site reads the ${noun} ${name}, and the merge result has no such name in ${file}. ${
          pair === undefined
            ? "Keep the name."
            : `Keep the name, or push ${pair} that stops reading it and run this check again after its Preview build.`
        }`,
      );
    }
  }
  const { base: baseVersion, head: version } = pluginVersion;
  if (gt(version, baseVersion) && !manifest.changelog.includes(version)) {
    const page = `content/changelog/${version}.mdx and its zh-CN page (the changelog-entry skill)`;
    failures.push(
      `The pull request raises the version of the Obsidian plugin from ${baseVersion} to ${version}, and the site has no changelog page for ${version}. ${
        pair === undefined
          ? `Add ${page} to zotlit-site first.`
          : `Push ${pair} with ${page}, and run this check again after its Preview build.`
      }`,
    );
  }
  return { failures, notes };
}
