import { annotationColorsForName } from "@zotlit/db";
import type { ExpressionNode } from "@zotlit/filter-expression";
import { searchFold } from "@zotlit/shared/search-fold";

import type { PlainFault, Span } from "./fault.ts";
import type { HitCondition } from "./search.ts";
import { hexOf } from "./short-forms.ts";

/** The root name of the unit that the search matched. */
export const MATCH = "match";

/** How a filter can read `match`: lifted into the hit of a search with a word, or refused because the query has none. With no use, `match` stands in no place, as in a Formula. */
export type MatchUse = "lift" | "no-search";

const FORMS =
  'match.colorName == "red", match.colorName != "red", match.color == "#ff6666", match.tags.contains("x"), match.tags.containsAny("x", "y") or !match.tags.contains("x")';

export type MatchFault = PlainFault & { readonly at: Span };

export function matchFault(
  kind: "no-search" | "place" | "shape",
  at: Span,
): MatchFault {
  switch (kind) {
    case "no-search":
      return {
        kind: "plain",
        code: "match-without-search",
        at,
        message:
          "match is the unit that the search matched, and this query has no search with a word.",
        action:
          "Add a word to the search, or remove the condition on match from the filter.",
      };
    case "place":
      return {
        kind: "plain",
        code: "invalid-filter",
        at,
        message:
          "match stands only as a part of the top-level && of the filter of a query with a search, not in an || or a ! around other parts, a list method or a Formula.",
        action:
          'Write the condition on match as its own part, such as match.colorName == "red" && date.year > 2015.',
      };
    case "shape":
      return {
        kind: "plain",
        code: "invalid-filter",
        at,
        message: "The search cannot test this condition on match.",
        action: `Write one of ${FORMS}; one part can join tests of match.colorName or match.color with ||.`,
      };
  }
}

const opened = (node: ExpressionNode): ExpressionNode =>
  node.type === "group" ? opened(node.expression) : node;

/** The operands of the top-level && of a filter, with each group opened. */
export function conjuncts(node: ExpressionNode): ExpressionNode[] {
  const inner = opened(node);
  return inner.type === "binary" && inner.operator === "&&"
    ? [...conjuncts(inner.left), ...conjuncts(inner.right)]
    : [inner];
}

function firstName(
  node: ExpressionNode,
  test: (name: string) => boolean,
): ExpressionNode | null {
  if (node.type === "identifier") return test(node.name) ? node : null;
  for (const child of Object.values(node).flat())
    if (typeof child === "object" && child !== null && "type" in child) {
      const found = firstName(child as ExpressionNode, test);
      if (found) return found;
    }
  return null;
}

/** The first read of `match` in the node, or null. */
export const matchRead = (node: ExpressionNode): ExpressionNode | null =>
  firstName(node, (name) => name === MATCH);

const NO_HIT: HitCondition = {
  colors: null,
  notColors: [],
  tags: [],
  notTags: [],
};

const memberOfMatch = (node: ExpressionNode): string | null =>
  node.type === "object-access" &&
  node.object.type === "identifier" &&
  node.object.name === MATCH
    ? node.property
    : null;

/** The stored colors that one test of a color names, or null for another node. */
function colorsOf(
  node: ExpressionNode,
  operator: "==" | "!=",
): string[] | null {
  if (node.type !== "binary" || node.operator !== operator) return null;
  const field = memberOfMatch(opened(node.left));
  const value = opened(node.right);
  if (value.type !== "string") return null;
  if (field === "colorName")
    return annotationColorsForName(searchFold(value.value)).map((color) =>
      color.toLowerCase(),
    );
  const hex = field === "color" ? hexOf(value.value) : null;
  return hex === null ? null : [hex];
}

function anyColor(node: ExpressionNode): string[] | null {
  const inner = opened(node);
  if (inner.type === "binary" && inner.operator === "||") {
    const left = anyColor(inner.left);
    const right = anyColor(inner.right);
    return left && right ? [...new Set([...left, ...right])] : null;
  }
  return colorsOf(inner, "==");
}

function tagsOf(node: ExpressionNode): string[] | null {
  if (node.type !== "call" || node.callee.type !== "object-access") return null;
  const { object, property } = node.callee;
  if (memberOfMatch(opened(object)) !== "tags") return null;
  if (property !== "contains" && property !== "containsAny") return null;
  const names = node.args.map(opened);
  if (names.length === 0 || (property === "contains" && names.length > 1))
    return null;
  const values = names.flatMap((name) =>
    name.type === "string" ? [name.value] : [],
  );
  return values.length === names.length ? values : null;
}

/** The hit condition of one part of the top-level && that reads `match`. */
export function matchPart(part: ExpressionNode): HitCondition | MatchFault {
  const node = opened(part);
  const colors = anyColor(node);
  if (colors) return { ...NO_HIT, colors };
  const notColors = colorsOf(node, "!=");
  if (notColors) return { ...NO_HIT, notColors };
  const tags = tagsOf(node);
  if (tags) return { ...NO_HIT, tags: [tags] };
  const notTags =
    node.type === "unary" && node.operator === "!"
      ? tagsOf(opened(node.operand))
      : null;
  if (notTags) return { ...NO_HIT, notTags };
  const read = matchRead(part)!;
  return firstName(part, (name) => name !== MATCH) === null
    ? matchFault("shape", { from: part.from, to: part.to })
    : matchFault("place", { from: read.from, to: read.to });
}

/** One hit condition for all parts: the colors of each part meet, each other set joins. */
export function mergeHits(parts: readonly HitCondition[]): HitCondition | null {
  if (parts.length === 0) return null;
  const unique = (values: readonly string[]) => [...new Set(values)];
  const colors = parts.flatMap(({ colors }) =>
    colors === null ? [] : [colors],
  );
  return {
    colors:
      colors.length === 0
        ? null
        : colors.reduce((kept, set) =>
            kept.filter((color) => set.includes(color)),
          ),
    notColors: unique(parts.flatMap(({ notColors }) => notColors)),
    tags: parts.flatMap(({ tags }) => tags),
    notTags: unique(parts.flatMap(({ notTags }) => notTags)),
  };
}
