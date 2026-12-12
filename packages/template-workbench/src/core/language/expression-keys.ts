import type { ExpressionSyntaxNode } from "@zotlit/filter-expression/editor";

import type {
  Caret,
  ExpressionCompletionResult,
  ExpressionName,
  ExpressionOption,
  ExpressionVocabulary,
} from "./expression-options.ts";
import { noteOf, ranked } from "./expression-options.ts";

function bracketKeyAt({ inner, pos, source }: Caret): {
  path: string;
  from: number;
  to: number;
  query: string;
  closed: boolean;
} | null {
  for (
    let node: ExpressionSyntaxNode | null = inner;
    node;
    node = node.parent
  ) {
    if (node.name !== "ArrayAccess") continue;
    const open = node.getChild("[");
    const close = node.getChild("]");
    const object = node.firstChild;
    if (!open || !object || open.to > pos || (close && close.from < pos))
      return null;
    const path = source.slice(object.from, object.to).replaceAll(/\s+/g, "");
    const closed = close !== null;
    const key = open.nextSibling;
    if (key?.name === "String" && key.from < pos) {
      const quoted =
        key.to - key.from > 1 && source[key.to - 1] === source[key.from];
      return {
        path,
        from: key.from,
        to: quoted && pos < key.to ? key.to : Math.max(pos, key.to),
        query: source.slice(key.from + 1, Math.min(pos, key.to)),
        closed,
      };
    }
    return source.slice(open.to, pos).trim() === ""
      ? { path, from: pos, to: pos, query: "", closed }
      : null;
  }
  return null;
}

export function keyCompletions(
  caret: Caret,
  vocabulary: ExpressionVocabulary,
): ExpressionCompletionResult | null | undefined {
  const key = bracketKeyAt(caret);
  if (!key) return undefined;
  const names: readonly ExpressionName[] | undefined =
    key.path === "vault"
      ? vocabulary.vault
      : key.path === vocabulary.custom?.path
        ? vocabulary.custom.names.map((name) => ({ name }))
        : undefined;
  if (!names) return undefined;
  const options = ranked(names, key.query, ({ name, label }) =>
    label === undefined ? [name] : [name, label],
  ).map(({ name, label }): ExpressionOption => {
    const quoted = JSON.stringify(name);
    return {
      label: quoted,
      insert: key.closed ? quoted : `${quoted}]`,
      kind: "key",
      ...noteOf(name, label),
    };
  });
  return options.length === 0 ? null : { from: key.from, to: key.to, options };
}
