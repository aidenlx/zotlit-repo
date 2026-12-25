import * as Atom from "effect/reactivity/Atom";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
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
  pdfTexts: Atom.Atom<PdfTextState | null>,
  listener: () => void,
): () => void {
  const signals: readonly Atom.Atom<unknown>[] = [
    searchIndexRevisionAtom,
    zoteroRevisionAtom,
    searchedLibrariesAtom,
    pdfTexts,
  ];
  const releases = signals.map((atom) =>
    registry.subscribe(atom, () => listener()),
  );
  return () => {
    for (const release of releases) release();
  };
}
