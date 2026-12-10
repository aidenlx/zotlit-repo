import { rcompare, valid } from "semver";
import type { ESTree } from "vite";
import { parseSync } from "vite";

import { regex } from "@zotlit/config/regex";

export interface FormatVersion {
  name: string;
  file: string;
  /** The path in a release from before the file moved, where git no longer sees the rename. */
  movedFrom?: string;
  constant: string;
}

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
    name: "Account session record",
    file: "packages/account/src/core/session-record.ts",
    constant: "SESSION_RECORD_VERSION",
  },
  {
    name: "Language Pack",
    file: "packages/obsidian-i18n/src/core/validation.ts",
    constant: "LANGUAGE_PACK_SCHEMA_VERSION",
  },
  {
    name: "Template data contract",
    file: "packages/db/src/contract/roots.ts",
    constant: "CONTRACT_VERSION",
  },
  {
    name: "Synthesized Template Document",
    file: "packages/templates/src/literature-note-template.ts",
    constant: "SYNTHESIZED_CONTRACT_VERSION",
  },
];

export function latestReleaseTag(tags: readonly string[]): string {
  const tag = tags.filter((tag) => valid(tag) !== null).sort(rcompare)[0];
  if (!tag)
    throw new Error(
      "No release tag found. Run git fetch origin --tags, then retry.",
    );
  return tag;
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
  if (!binding) return null;
  const { init } = binding;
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

export function compareFormatVersion(
  entry: FormatVersion,
  head: number | null,
  released: number | null,
): string | null {
  if (head !== null && (released === null ? head === 1 : head <= released + 1))
    return null;
  return `${entry.name}: ${entry.constant} (${entry.file}): HEAD=${head ?? "absent"}, release=${released ?? "absent"}. One bump per release; a version that has not shipped stays where it is (a new format starts at 1).`;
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
