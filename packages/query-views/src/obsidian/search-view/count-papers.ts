import type { SearchViewState } from "#core/search-view/model.ts";
import type { CitingReads } from "#obsidian/citing-papers/reads.ts";
import type * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";

function papersToCount(
  before: SearchViewState,
  now: SearchViewState,
): readonly string[] | null {
  if (now._tag !== "Answered") return null;
  const { papers } = now.shown;
  return before._tag === "Answered" &&
    before.ask === now.ask &&
    before.shown.papers.length === papers.length
    ? null
    : papers.map(({ key }) => key);
}

/** Counts the citing papers of each answer. Show more under a paper lists the same papers, so it counts nothing. */
export function countAnsweredPapers(
  registry: ViewRegistryHandle,
  search: Atom.Atom<SearchViewState>,
  citing: Pick<CitingReads, "count" | "clear">,
): () => void {
  let before = registry.get(search);
  return registry.subscribe(search, (now) => {
    const papers = papersToCount(before, now);
    before = now;
    if (now._tag === "Empty") citing.clear();
    else if (papers !== null) citing.count(papers);
  });
}
