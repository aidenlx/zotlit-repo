import type { Operand } from "#scope-walk";
import { parseSync } from "vite";

import { regex } from "@zotlit/config/regex";

import { literalOf, walkScopes } from "#scope-walk";

export interface MessageKey {
  readonly key: string;
  readonly fluentId?: string;
}

export interface MessageSource {
  readonly path: string;
  readonly text: string;
}

const SCRIPT = regex("\\.[cm]?[jt]sx?$");

export function messageKeys(
  catalog: Readonly<Record<string, unknown>>,
): MessageKey[] {
  const keys: MessageKey[] = [];
  for (const [key, value] of Object.entries(catalog)) {
    if (key.startsWith("$")) continue;
    if (key !== "zotero") {
      keys.push({ key });
      continue;
    }
    for (const name of Object.keys(value as Record<string, unknown>))
      keys.push({
        key: `zotero.${name}`,
        fluentId: `zotlit-${name.replaceAll("_", "-")}`,
      });
  }
  return keys;
}

function unwrapped(node: Operand): Operand {
  let current = node;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSNonNullExpression" ||
    current.type === "ParenthesizedExpression"
  )
    current = current.expression;
  return current;
}

function scriptNames({ path, text }: MessageSource, names: Set<string>) {
  walkScopes(parseSync(path, text).program, ({ node }) => {
    const name =
      node.type === "MemberExpression"
        ? node.computed
          ? literalOf(unwrapped(node.property))
          : node.property.type === "Identifier"
            ? node.property.name
            : undefined
        : node.type === "Literal" || node.type === "TemplateLiteral"
          ? literalOf(node)
          : undefined;
    if (name !== undefined) names.add(name);
  });
}

function markupNames({ text }: MessageSource, names: Set<string>) {
  for (const word of text.matchAll(/[\w.-]+/g)) {
    names.add(word[0]);
    for (const part of word[0].split(".")) names.add(part);
  }
}

export function unusedMessageKeys(
  keys: readonly MessageKey[],
  sources: Iterable<MessageSource>,
): string[] {
  const names = new Set<string>();
  for (const source of sources)
    if (SCRIPT.test(source.path)) scriptNames(source, names);
    else markupNames(source, names);
  return keys
    .filter(
      ({ key, fluentId }) =>
        !names.has(key) && (fluentId === undefined || !names.has(fluentId)),
    )
    .map(({ key }) => key);
}

export function compareWithBaseline(
  unused: readonly string[],
  baseline: readonly string[],
  keys: readonly MessageKey[],
): { added: string[]; used: string[]; gone: string[] } {
  const known = new Set(keys.map(({ key }) => key));
  const now = new Set(unused);
  const before = new Set(baseline);
  return {
    added: unused.filter((key) => !before.has(key)),
    used: baseline.filter((key) => known.has(key) && !now.has(key)),
    gone: baseline.filter((key) => !known.has(key)),
  };
}
