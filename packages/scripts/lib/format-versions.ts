import { prerelease, rcompare, valid } from "semver";
import type { ESTree } from "vite";
import { parseSync } from "vite";

import { regex } from "@zotlit/config/regex";

export interface FormatVersion {
  name: string;
  file: string;
  /** The path in a release from before the file moved, where git no longer sees the rename. */
  movedFrom?: string;
  constant: string;
  field?: string;
  firstValue?: number;
}

/**
 * Register a new ZotLit-owned persisted format at version 1, or at its
 * `firstValue`, with a decimal integer literal. Keep upstream schema pins and Fixture copies with
 * their owners. Zotero's minimum compatible version and CLI and wire protocol
 * versions follow compatibility or exchange contracts.
 */
export const formatVersions: readonly FormatVersion[] = [
  {
    name: "Citation store",
    file: "packages/citations/src/worker/citation-index/store.ts",
    movedFrom: "packages/citations/src/core/citation-index/store.ts",
    constant: "SCHEMA_VERSION",
  },
  {
    name: "Citation scanner",
    file: "packages/citations/src/worker/citation-index/store.ts",
    movedFrom: "packages/citations/src/core/citation-index/store.ts",
    constant: "SCANNER_REVISION",
  },
  {
    name: "Excerpt store",
    file: "packages/annotations/src/obsidian/excerpt-image/store.ts",
    constant: "SCHEMA_VERSION",
  },
  {
    name: "Excerpt cache identity",
    file: "packages/annotations/src/obsidian/excerpt-image/contract.ts",
    constant: "EXCERPT_RENDERER_VERSION",
  },
  {
    name: "Unsent annotation store",
    file: "packages/annotations/src/core/unsent-annotation/store.ts",
    constant: "SCHEMA_VERSION",
  },
  {
    name: "Settings",
    file: "packages/plugin-services/src/obsidian/settings/service.ts",
    constant: "CURRENT_VERSION",
  },
  {
    name: "Remembered write authorization",
    file: "packages/plugin-services/src/obsidian/zotero-local-api/write-authorization.ts",
    constant: "RECORD_VERSION",
  },
  {
    name: "Attachment file inventory",
    file: "packages/plugin-services/src/worker/attachment-file/layout.ts",
    constant: "RECORD_VERSION",
  },
  {
    name: "Account session record",
    file: "packages/account/src/core/session-record.ts",
    constant: "SESSION_RECORD_VERSION",
  },
  {
    name: "Template data contract",
    file: "packages/shared/src/template-contract/roots.ts",
    movedFrom: "packages/db/src/contract/roots.ts",
    constant: "CONTRACT_VERSION",
  },
  {
    name: "Item Index",
    file: "packages/db/src/search/index-tables.ts",
    constant: "SEARCH_INDEX_VERSION",
  },
  {
    name: "Unit index",
    file: "packages/db/src/search/units.ts",
    constant: "UNIT_INDEX_VERSION",
  },
  {
    name: "PDF page index rules",
    file: "packages/db/src/pdf-text/page-text.ts",
    constant: "PAGE_RULES_VERSION",
  },
  {
    name: "PDF citation matcher",
    file: "packages/db/src/pdf-text/match-citations.ts",
    constant: "MATCHER_VERSION",
  },
  {
    name: "PDF record",
    file: "packages/db/src/pdf-record/types.ts",
    constant: "RECORD_VERSION",
  },
  {
    name: "Search Tokenizer",
    file: "packages/search-tokenizer/src/lib.rs",
    constant: "VERSION",
  },
  {
    name: "zotlit:read envelope",
    file: "packages/query-views/src/worker/pdf-read/contract.ts",
    constant: "CONTRACT_VERSION",
  },
  {
    name: "Resource pack",
    file: "packages/resource-pack/src/format.ts",
    constant: "PACK_COMPAT",
  },
  {
    name: "Reader API major",
    file: "packages/reader-api/src/connect.ts",
    constant: "READER_API",
    field: "major",
  },
  {
    name: "Reader API minor",
    file: "packages/reader-api/src/connect.ts",
    constant: "READER_API",
    field: "minor",
    firstValue: 0,
  },
];

/** A numeric version in the src of a workspace that does not follow the rule of one bump per release, and the contract that sets it. */
export interface OtherVersion {
  file: string;
  constant: string;
  contract: string;
}

export const otherVersions: readonly OtherVersion[] = [
  {
    file: "packages/protocol/src/version.ts",
    constant: "PROTOCOL_VERSION",
    contract: "wire protocol: compareHttpSurface",
  },
  {
    file: "packages/zotero-types/src/vocabulary.ts",
    constant: "ZOTERO_SCHEMA_VERSION",
    contract: "upstream Zotero schema pin",
  },
  {
    file: "packages/notes/src/core/note-import/note-marks.ts",
    constant: "MIN_SCHEMA_VERSION",
    contract: "minimum schema of a Zotero note",
  },
  {
    file: "packages/citations/src/core/pandoc/contract.ts",
    constant: "CONTRACT_VERSION",
    contract: "exchange with the Pandoc filter",
  },
  {
    file: "packages/citations/src/obsidian/citation-index/cli/envelope.ts",
    constant: "CONTRACT_VERSION",
    contract: "CLI envelope",
  },
  {
    file: "packages/plugin-services/src/obsidian/library-scope/cli.ts",
    constant: "CONTRACT_VERSION",
    contract: "CLI envelope",
  },
  {
    file: "packages/template-workbench/src/desktop/cli/envelope.ts",
    constant: "CONTRACT_VERSION",
    contract: "CLI envelope",
  },
  {
    file: "packages/query-views/src/worker/item-query/contract.ts",
    constant: "CONTRACT_VERSION",
    contract:
      "CLI envelope (contract-version.json, read also by the zotlit-query skill)",
  },
  {
    file: "packages/cloud-testing/src/fake.ts",
    constant: "PDF_RECORD_VERSION",
    contract: "PDF text record that the engine of ZotLit Cloud accepts",
  },
];

export const officialTags = (tags: readonly string[]): string[] =>
  tags.filter((tag) => valid(tag) !== null && prerelease(tag) === null);

export function latestReleaseTag(tags: readonly string[], prefix = ""): string {
  const version = tags
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .filter((version) => valid(version) !== null)
    .sort(rcompare)[0];
  if (!version)
    throw new Error(
      "No release tag found. Run git fetch origin --tags, or git fetch --unshallow origin --tags in a shallow clone, then retry.",
    );
  return `${prefix}${version}`;
}

export interface ModuleBinding {
  readonly name: string;
  readonly init: ESTree.Expression | null;
}

export function moduleBindings(
  source: string,
  file = "module.ts",
): ModuleBinding[] {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0)
    throw new Error(`${file} cannot be parsed: ${errors[0]!.message}`);
  const bindings: ModuleBinding[] = [];
  const locals = new Map<string, ESTree.Expression | null>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations)
      if (id.type === "Identifier") {
        locals.set(id.name, init ?? null);
        bindings.push({ name: id.name, init: init ?? null });
      }
  }
  for (const statement of program.body)
    if (statement.type === "ExportNamedDeclaration" && !statement.source)
      for (const { local, exported } of statement.specifiers) {
        const localName =
          local.type === "Identifier" ? local.name : local.value;
        const name =
          exported.type === "Identifier" ? exported.name : exported.value;
        const init = locals.get(localName);
        if (init !== undefined && name !== localName)
          bindings.push({ name, init });
      }
  return bindings;
}

export function readFormatVersion(
  source: string,
  constant: string,
): number | null {
  const binding = moduleBindings(source).find(({ name }) => name === constant);
  return binding ? integerOf(binding.init, constant) : null;
}

function integerOf(init: ESTree.Expression | null, constant: string): number {
  if (
    init?.type !== "Literal" ||
    typeof init.value !== "number" ||
    !regex("^[0-9]+$").test(init.raw ?? "") ||
    !Number.isSafeInteger(init.value)
  )
    throw new Error(
      `${constant}: use a decimal integer literal for a registered format version.`,
    );
  return init.value;
}

export function readVersionOf(
  { file, constant, field }: Omit<FormatVersion, "name">,
  source: string,
): number | null {
  if (file.endsWith(".rs")) {
    const constants = source.matchAll(
      regex("^pub const (\\w+): u32 = (\\d+);$", "gmu"),
    );
    for (const [, name, value] of constants)
      if (name === constant) return Number(value);
    return null;
  }
  if (field === undefined) return readFormatVersion(source, constant);
  const init = moduleBindings(source).find(
    ({ name }) => name === constant,
  )?.init;
  const object = init?.type === "TSAsExpression" ? init.expression : init;
  if (object?.type !== "ObjectExpression") return null;
  const property = object.properties.find(
    (member) =>
      member.type === "Property" &&
      member.key.type === "Identifier" &&
      member.key.name === field,
  );
  return property?.type === "Property"
    ? integerOf(property.value, `${constant}.${field}`)
    : null;
}

export function compareFormatVersion(
  entry: FormatVersion,
  head: number | null,
  released: number | null,
): string | null {
  const first = entry.firstValue ?? 1;
  if (
    head !== null &&
    (released === null ? head === first : head <= released + 1)
  )
    return null;
  return `${entry.name}: ${entry.constant} (${entry.file}): HEAD=${head ?? "absent"}, release=${released ?? "absent"}. One bump per release; a version that has not shipped stays where it is (this format starts at ${first}).`;
}

export interface ReleasedEntries {
  name: string;
  file: string;
}

export const releasedEntries: readonly ReleasedEntries[] = [
  {
    name: "Account session records",
    file: "packages/account/src/core/session-record.released.json",
  },
  {
    name: "Public URI Links",
    file: "apps/obsidian/src/released-links.json",
  },
  {
    name: "Citation scanner records",
    file: "packages/citations/src/worker/citation-index/scanner-revisions.released.json",
  },
];

export function compareReleasedEntries(
  entry: ReleasedEntries,
  head: string | null,
  released: string | null,
): string | null {
  if (released === null) return null;
  const entriesOf = (text: string) =>
    (JSON.parse(text) as unknown[]).map((item) =>
      JSON.stringify(item, (_key, value: unknown) =>
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).toSorted(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : value,
      ),
    );
  const kept = new Set(head === null ? [] : entriesOf(head));
  const missing = entriesOf(released).filter((item) => !kept.has(item));
  if (missing.length === 0) return null;
  return `${entry.name} (${entry.file}): HEAD changed or removed entries that the release holds:\n  ${missing.join("\n  ")}\nEach entry is data that a release wrote: leave it as it is, and add a new entry for a new shape.`;
}

export const HTTP_SURFACE_FILE = "packages/protocol/src/http-surface.json";

/** The form that packages/protocol/src/http-surface.test.ts writes. */
export interface HttpSurface {
  version: number;
  headers: Record<string, "required" | "optional">;
  bodies: Record<string, HttpValue>;
}

export interface HttpValue {
  type?: string;
  fields?: Record<string, HttpValue>;
  items?: HttpValue;
  oneOf?: Record<string, HttpValue>;
  checks?: string;
  optional?: true;
  whenAbsent?: unknown;
}

// Both peers send and read each value, so a value that both know stays the
// same, and only an optional field can be new.
function valueBreaks(
  path: string,
  released: HttpValue,
  head: HttpValue,
): string[] {
  const facts = ({ type, checks, optional, whenAbsent, ...rest }: HttpValue) =>
    [
      optional ? "optional" : "required",
      type ?? Object.keys(rest).join(),
      checks,
      whenAbsent !== undefined && `${JSON.stringify(whenAbsent)} when absent`,
    ]
      .filter(Boolean)
      .join(", ");
  if (facts(released) !== facts(head))
    return [`${path} changed from (${facts(released)}) to (${facts(head)})`];
  const breaks: string[] = [];
  if (released.items && head.items)
    breaks.push(...valueBreaks(`${path}[]`, released.items, head.items));
  for (const kind of ["fields", "oneOf"] as const) {
    const before = released[kind] ?? {};
    const after = head[kind] ?? {};
    for (const [name, value] of Object.entries(before))
      breaks.push(
        ...(after[name]
          ? valueBreaks(`${path} ${name}`, value, after[name])
          : [`${path} ${name} is gone`]),
      );
    for (const [name, value] of Object.entries(after))
      if (!before[name] && !value.optional)
        breaks.push(
          `${path} ${name} is new${kind === "fields" ? " and required" : ""}`,
        );
  }
  return breaks;
}

function surfaceBreaks(released: HttpSurface, head: HttpSurface): string[] {
  const headerFields = ({ headers }: HttpSurface): HttpValue => ({
    fields: Object.fromEntries(
      Object.entries(headers).map(([name, presence]) => [
        name.toLowerCase(),
        presence === "optional" ? { optional: true } : {},
      ]),
    ),
  });
  return [
    ...valueBreaks("header", headerFields(released), headerFields(head)),
    ...Object.entries(released.bodies).flatMap(([route, body]) =>
      head.bodies[route]
        ? valueBreaks(route, body, head.bodies[route])
        : [`${route} is gone`],
    ),
  ];
}

export interface HttpRelease {
  tag: string;
  surface: HttpSurface;
}

/**
 * The version goes up only. HEAD keeps the highest released version, unless it
 * breaks a release that has that version.
 */
export function compareHttpSurface(
  releases: readonly HttpRelease[],
  head: HttpSurface,
): string | null {
  const highest = Math.max(...releases.map(({ surface }) => surface.version));
  const current = releases.filter(({ surface }) => surface.version === highest);
  const tags = current.map(({ tag }) => tag).join(" and ");
  const breaks = new Set(
    current.flatMap(({ surface }) => surfaceBreaks(surface, head)),
  );
  const versions = `PROTOCOL_VERSION is ${head.version} in HEAD and ${highest} in ${tags}`;
  const set = "PROTOCOL_VERSION in packages/protocol/src/version.ts";
  if (breaks.size > 0)
    return head.version > highest
      ? null
      : `${versions}, and ${HTTP_SURFACE_FILE} has changes that break the release:\n  ${[...breaks].join("\n  ")}\nKeep each released field and value as it is and add a field as an optional one, or set ${set} to ${highest + 1}.`;
  if (head.version === highest) return null;
  return head.version < highest
    ? `${versions}. The version goes up only: set ${set} to ${highest}.`
    : `${versions}, but ${HTTP_SURFACE_FILE} records no change that breaks the release. A bump makes the plugin answer 426 to every request of the other version: set ${set} to ${highest}. If the meaning of a field changed, give the field a new name. The check then sees a break and accepts the bump.`;
}
