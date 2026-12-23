import type { TagFacts, TagRole } from "@zotlit/db/pdf-record";
import { TAG_ROLES } from "@zotlit/db/pdf-record";

import type { PageLines } from "./lines.ts";
import type { PdfStructNode } from "./source.ts";
import { mcidOf } from "./source.ts";

const isTagRole = (role: string | undefined): role is TagRole =>
  (TAG_ROLES as readonly (string | undefined)[]).includes(role);

/** The tags of the page in the order of the tree, each parent before its children. */
export function pageTags(
  tree: PdfStructNode | null,
  linesOfMcid: PageLines["linesOfMcid"],
): TagFacts[] {
  const tags: { role: TagRole; parent: number | null; lines: Set<number> }[] =
    [];
  const walk = (node: PdfStructNode, around: readonly number[]): void => {
    const mcid = mcidOf(node.id);
    if (node.type === "content" && mcid !== null) {
      for (const line of linesOfMcid.get(mcid) ?? [])
        for (const tag of around) tags[tag]!.lines.add(line);
      return;
    }
    let inside = around;
    if (isTagRole(node.role)) {
      const parent = around.at(-1) ?? null;
      const index = tags.push({ role: node.role, parent, lines: new Set() });
      inside = [...around, index - 1];
    }
    for (const child of node.children ?? []) walk(child, inside);
  };
  if (tree) walk(tree, []);
  return tags.map(({ role, parent, lines }) => ({
    role,
    parent,
    lines: [...lines].toSorted((a, b) => a - b),
  }));
}
