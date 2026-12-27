import * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { libraryScopeStateAtom } from "@zotlit/plugin-services/obsidian/library-scope/atoms.ts";
import {
  searchIndexRevisionAtom,
  zoteroRevisionAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";

const searchedLibrariesAtom = Atom.map(
  libraryScopeStateAtom,
  ({ effective }) => effective,
);

export function onSearchData(
  registry: ViewRegistryHandle,
  pdfRevision: Atom.Atom<unknown>,
  listener: () => void,
): () => void {
  const signals: readonly Atom.Atom<unknown>[] = [
    searchIndexRevisionAtom,
    zoteroRevisionAtom,
    searchedLibrariesAtom,
    pdfRevision,
  ];
  const releases = signals.map((atom) =>
    registry.subscribe(atom, () => listener()),
  );
  return () => {
    for (const release of releases) release();
  };
}
