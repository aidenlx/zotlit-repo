import { readCreatorSweepWindow } from "@zotlit/db/item-query";
import { searchFold } from "@zotlit/shared/search-fold";

import { anyElement, stringLiteral } from "./candidate-plan.ts";
import { asciiNameWords } from "./filter-functions.ts";
import type { FilterNode } from "./filter-plan.ts";
import type { LibrarySweep } from "./text-sweep.ts";

/** SQLite fails a LIKE pattern longer than 50,000 bytes. */
const MAX_PATTERN_LENGTH = 1_000;

const EXACT_NAME_TESTS = new Set(["contains", "startsWith", "endsWith"]);

function creatorCondition(node: FilterNode<never>) {
  const element = anyElement(node);
  const condition = element?.expression ?? node;
  if (condition.kind !== "method" || condition.args.length !== 1) return null;
  const { name, subject } = condition;
  if (element && (subject.kind !== "binding" || subject.name !== "value"))
    return null;
  const list = element?.subject ?? subject;
  if (list.kind !== "field" || list.name !== "creators") return null;
  const text = stringLiteral(condition.args[0]);
  const folded = name === "icontains";
  const exact = element ? EXACT_NAME_TESTS.has(name) : name === "contains";
  return text !== null && (folded || exact) ? { text, folded } : null;
}

/** For a condition on a creator name or on a part of it, a sweep that gives at least the items with a name that contains the text. */
export function lowerCreatorSweep(
  node: FilterNode<never>,
): LibrarySweep | null {
  const condition = creatorCondition(node);
  if (!condition) return null;
  const { text, folded } = condition;
  const foldedText = searchFold(text);
  if (!/[\p{L}\p{N}]/u.test(foldedText)) return null;
  const like = folded
    ? asciiNameWords(text)?.join("%")
    : text.replaceAll(/[%_]/g, "_");
  const names = {
    pattern:
      like === undefined ? null : `%${like.slice(0, MAX_PATTERN_LENGTH)}%`,
    named: folded
      ? (name: string) => searchFold(name).includes(foldedText)
      : null,
  };
  return {
    kind: "creators",
    key: [folded, text],
    readWindow: (page) => readCreatorSweepWindow({ ...page, ...names }),
  };
}
