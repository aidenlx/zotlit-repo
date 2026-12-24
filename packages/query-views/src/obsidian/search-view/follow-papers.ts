import type { SearchViewState, Shown } from "#core/search-view/model.ts";
import type * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";

interface PapersFollower {
  /** `again`: a new read of the same Ask, for example after a change of the library. */
  readonly listed: (shown: Shown, { again }: { again: boolean }) => void;
  readonly clear: () => void;
}

/** Tells each answer and each longer list of papers. Show more under a paper lists the same papers, so it tells nothing. */
export function followPapers(
  registry: ViewRegistryHandle,
  search: Atom.Atom<SearchViewState>,
  { listed, clear }: PapersFollower,
): () => void {
  let before = registry.get(search);
  return registry.subscribe(search, (now) => {
    const last = before;
    before = now;
    if (now._tag === "Empty") return clear();
    if (now._tag !== "Answered") return;
    const { shown } = now;
    if (
      last._tag === "Answered" &&
      last.ask === now.ask &&
      last.shown.papers.length === shown.papers.length
    )
      return;
    const again =
      last._tag === "Asking" &&
      last.previewed !== true &&
      last.shown?.ask === now.ask;
    listed(shown, { again });
  });
}
