import type { AnnotationCandidateLeaf } from "@zotlit/db/item-query";

import type { CandidateSources } from "./candidate-plan.ts";
import { equality } from "./candidate-plan.ts";
import type { FilterNode } from "./filter-plan.ts";
import { lowerIndexedKeySelection } from "./indexed-key-selection.ts";

const HEX_COLOR = /^#[0-9a-f]{6}$/u;

function hexColorInAnyCase<Item>(node: FilterNode<Item>): string | null {
  if (node.kind !== "binary" || node.operator !== "==") return null;
  for (const [lowered, literal] of [
    [node.left, node.right],
    [node.right, node.left],
  ] as const)
    if (
      lowered.kind === "method" &&
      lowered.name === "lower" &&
      lowered.subject.kind === "field" &&
      lowered.subject.name === "color" &&
      literal.kind === "literal" &&
      typeof literal.value === "string" &&
      HEX_COLOR.test(literal.value)
    )
      return literal.value;
  return null;
}

export function lowerAnnotationCandidate<Item>(
  node: FilterNode<Item>,
  sources: CandidateSources,
): AnnotationCandidateLeaf | null {
  const keys = lowerIndexedKeySelection(node, "annotations", sources.library);
  if (keys?.target === "self") return { kind: "keys", keys: keys.keys };
  const ownKey = equality(node, (name) => name === "key");
  if (ownKey) return { kind: "keys", keys: [ownKey.value] };
  const equals = equality(
    node,
    (name) => name === "type" || name === "color" || name === "colorName",
  );
  if (equals)
    return {
      kind: equals.name === "type" ? "type" : "color",
      value: equals.value,
    };
  const hex = hexColorInAnyCase(node);
  if (hex !== null) return { kind: "color", value: hex };
  if (
    node.kind === "method" &&
    node.name === "contains" &&
    node.subject.kind === "field" &&
    node.subject.name === "tags" &&
    node.args[0]?.kind === "literal" &&
    typeof node.args[0].value === "string"
  ) {
    return { kind: "tag", value: node.args[0].value };
  }
  return null;
}
