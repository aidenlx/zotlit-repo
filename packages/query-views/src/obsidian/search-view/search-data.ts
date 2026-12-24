import type * as Atom from "effect/reactivity/Atom";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  searchIndexRevisionAtom,
  zoteroRevisionAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";

/** Calls the listener after each change that a search or a count of citing papers can show. */
export function onSearchData(
  registry: ViewRegistryHandle,
  pdfTexts: Atom.Atom<PdfTextState | null>,
  listener: () => void,
): () => void {
  const signals: readonly Atom.Atom<unknown>[] = [
    searchIndexRevisionAtom,
    zoteroRevisionAtom,
    pdfTexts,
  ];
  const releases = signals.map((atom) =>
    registry.subscribe(atom, () => listener()),
  );
  return () => {
    for (const release of releases) release();
  };
}
