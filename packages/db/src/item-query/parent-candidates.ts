import { Effect } from "effect";

import type { SeekCandidateLeaf } from "./candidate-set.ts";
import { readUnorderedCandidateSet } from "./candidate-set.ts";
import { readItemIDs } from "./database.ts";
import { SCAN_PAGE_SIZE } from "./scan-page.ts";
import { annotationsOfAttachments } from "./sql/annotationsOfAttachments.sql";
import { annotationsOfPapers } from "./sql/annotationsOfPapers.sql";
import { attachmentsOfPapers } from "./sql/attachmentsOfPapers.sql";

import { jsonList } from "#queries/_shared.ts";

export type ParentCandidateRelation =
  | "attachment-item"
  | "annotation-item"
  | "annotation-attachment";
export type ParentCandidateLeaf =
  | SeekCandidateLeaf
  | { readonly kind: "key"; readonly value: string };

export interface ParentItemsLeaf {
  readonly kind: "items";
  readonly itemIDs: readonly number[];
}

export interface ParentCandidates {
  readonly itemIDs: number[];
  readonly exhausted: boolean;
}

const statements = {
  "attachment-item": attachmentsOfPapers,
  "annotation-item": annotationsOfPapers,
  "annotation-attachment": annotationsOfAttachments,
};

export const readParentCandidateSet = Effect.fnUntraced(function* ({
  relation,
  libraryID,
  leaf,
  limit,
  budget,
}: {
  relation: ParentCandidateRelation;
  libraryID: number;
  leaf: ParentCandidateLeaf | ParentItemsLeaf;
  limit: number;
  budget: number;
}) {
  const parents =
    leaf.kind === "items"
      ? leaf.itemIDs
      : yield* readUnorderedCandidateSet({
          libraryID,
          limit: budget + 1,
          leaf: parentItemLeaf(leaf),
        });
  if (parents.length > budget) return { itemIDs: [], exhausted: true };
  const itemIDs: number[] = [];
  const childLimit = Math.min(limit, budget + 1);
  for (let start = 0; start < parents.length; start += SCAN_PAGE_SIZE) {
    const children = yield* readItemIDs(
      "parent-child-candidate-set",
      statements[relation]({
        libraryID,
        itemIDs: jsonList(parents.slice(start, start + SCAN_PAGE_SIZE)),
        limit: childLimit - itemIDs.length,
      }),
    );
    itemIDs.push(...children);
    if (itemIDs.length >= childLimit) break;
  }
  return {
    itemIDs,
    exhausted: itemIDs.length > budget,
  } satisfies ParentCandidates;
});

function parentItemLeaf(leaf: ParentCandidateLeaf): SeekCandidateLeaf {
  if (leaf.kind !== "key") return leaf;
  return { kind: "key", key: "key" in leaf ? leaf.key : leaf.value };
}
