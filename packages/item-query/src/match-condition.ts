import { annotationColorsForName } from "@zotlit/db";
import type { ExpressionNode } from "@zotlit/filter-expression";
import { searchFold } from "@zotlit/shared/search-fold";

import type { PlainFault, Span } from "./fault.ts";
import type { HitCondition } from "./search.ts";
import { hexOf } from "./short-forms.ts";

export const MATCH = "match";

export type MatchUse = "lift" | "no-search";

const COLOR_FIELDS: Readonly<
  Record<
    string,
    { readonly example: string; colors(value: string): string[] | null }
  >
> = {
  colorName: {
    example: '"red"',
    colors: (value) =>
      annotationColorsForName(searchFold(value)).map((color) =>
        color.toLowerCase(),
      ),
  },
  color: {
    example: '"#ff6666"',
    colors: (value) => {
      const hex = hexOf(value);
      return hex === null ? null : [hex];
    },
  },
};

const TAG_METHODS: Readonly<
  Record<string, { readonly example: string; readonly most: number }>
> = {
  contains: { example: '"x"', most: 1 },
  containsAny: { example: '"x", "y"', most: Infinity },
};

const FORMS = [
  ...Object.entries(COLOR_FIELDS).flatMap(([field, { example }]) =>
    ["==", "!="].map((operator) => `match.${field} ${operator} ${example}`),
  ),
  ...Object.entries(TAG_METHODS).flatMap(([method, { example }]) =>
    ["", "!"].map((not) => `${not}match.tags.${method}(${example})`),
  ),
];

export type MatchFault = PlainFault & {
  readonly at: Span;
  readonly indexAdvice: "filter";
};

const forCustomField = (custom: string | null) =>
  custom === null
    ? ""
    : ` For a custom field with the name ${MATCH}, write ${custom}.`;

export function matchFault(
  kind: "no-search" | "place" | "shape",
  at: Span,
  custom: string | null = null,
): MatchFault {
  switch (kind) {
    case "no-search":
      return {
        kind: "plain",
        code: "match-without-search",
        indexAdvice: "filter",
        at,
        message:
          "match is the unit that the search matched, and this query has no search with a word.",
        action: `Add a word to the search, or remove the condition on match from the filter.${forCustomField(custom)}`,
      };
    case "place":
      return {
        kind: "plain",
        code: "invalid-filter",
        indexAdvice: "filter",
        at,
        message:
          "match stands only as a part of the top-level && of the filter of a query with a search, not in an || or a ! around other parts, a list method or a Formula.",
        action: `Write the condition on match as its own part, such as match.colorName == "red" && date.year > 2015.${forCustomField(custom)}`,
      };
    case "shape":
      return {
        kind: "plain",
        code: "invalid-filter",
        indexAdvice: "filter",
        at,
        message: "The search cannot test this condition on match.",
        action: `Write one of ${FORMS.slice(0, -1).join(", ")} or ${FORMS.at(-1)}; one part can join tests of match.colorName or match.color with ||.${forCustomField(custom)}`,
      };
  }
}

function unquoted(node: ExpressionNode): MatchFault | null {
  const inner = opened(node);
  if (inner.type === "unary" && inner.operator === "!")
    return unquoted(inner.operand);
  if (inner.type === "binary" && inner.operator === "||")
    return unquoted(inner.left) ?? unquoted(inner.right);
  if (
    inner.type === "binary" &&
    (inner.operator === "==" || inner.operator === "!=")
  ) {
    const field = memberOfMatch(opened(inner.left));
    const value = opened(inner.right);
    return field !== null &&
      Object.hasOwn(COLOR_FIELDS, field) &&
      value.type !== "string"
      ? valueFault(
          value,
          `match.${field} ${inner.operator} ${COLOR_FIELDS[field]!.example}`,
        )
      : null;
  }
  if (inner.type !== "call" || inner.callee.type !== "object-access")
    return null;
  const { object, property } = inner.callee;
  if (
    memberOfMatch(opened(object)) !== "tags" ||
    !Object.hasOwn(TAG_METHODS, property)
  )
    return null;
  const value = inner.args.map(opened).find(({ type }) => type !== "string");
  return value
    ? valueFault(
        value,
        `match.tags.${property}(${TAG_METHODS[property]!.example})`,
      )
    : null;
}

const valueFault = (value: ExpressionNode, example: string): MatchFault => ({
  kind: "plain",
  code: "invalid-filter",
  indexAdvice: "filter",
  at: { from: value.from, to: value.to },
  message: "A condition on match needs a value in quotes.",
  action: `Write the value in quotes, such as ${example}.`,
});

function readsMatchWhole(node: ExpressionNode): boolean {
  if (node.type === "identifier") return node.name === MATCH;
  if (
    node.type === "object-access" &&
    node.object.type === "identifier" &&
    node.object.name === MATCH
  )
    return false;
  return Object.values(node)
    .flat()
    .some(
      (child) =>
        typeof child === "object" &&
        child !== null &&
        "type" in child &&
        readsMatchWhole(child as ExpressionNode),
    );
}

const opened = (node: ExpressionNode): ExpressionNode =>
  node.type === "group" ? opened(node.expression) : node;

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

function colorsOf(
  node: ExpressionNode,
  operator: "==" | "!=",
): string[] | null {
  if (node.type !== "binary" || node.operator !== operator) return null;
  const field = memberOfMatch(opened(node.left));
  const value = opened(node.right);
  if (field === null || !Object.hasOwn(COLOR_FIELDS, field)) return null;
  return value.type === "string"
    ? COLOR_FIELDS[field]!.colors(value.value)
    : null;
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
  if (!Object.hasOwn(TAG_METHODS, property)) return null;
  const names = node.args.map(opened);
  if (names.length === 0 || names.length > TAG_METHODS[property]!.most)
    return null;
  const values = names.flatMap((name) =>
    name.type === "string" ? [name.value] : [],
  );
  return values.length === names.length ? values : null;
}

export function matchPart(
  part: ExpressionNode,
  custom: string,
): HitCondition | MatchFault {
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
  const value = unquoted(node);
  if (value) return value;
  const read = matchRead(part)!;
  const whole = readsMatchWhole(part) ? custom : null;
  return firstName(part, (name) => name !== MATCH) === null
    ? matchFault("shape", { from: part.from, to: part.to }, whole)
    : matchFault("place", { from: read.from, to: read.to }, whole);
}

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
