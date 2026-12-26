import { Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { CloudPdfTexts } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";

import { makeCloudPageSearch } from "./cloud-pages.ts";
import type { SearchedPdfs } from "./pdf-note.ts";
import { searchesPdfs } from "./pdf-note.ts";
import type { PageSource } from "./runner.ts";

/** How the Search View finds the pages of the PDFs on this device. */
export interface PdfSearch {
  readonly state: Atom.Atom<SearchedPdfs | null>;
  /** Changes when the same search can find other pages. */
  readonly data: Atom.Atom<unknown>;
  source(state: SearchedPdfs | null): PageSource;
}

const storedPages = (pdfTexts: Atom.Atom<PdfTextState | null>): PdfSearch => ({
  state: pdfTexts,
  data: pdfTexts,
  source: (state) => (searchesPdfs(state) ? "stored" : "none"),
});

/** A device that reads PDFs searches the texts that it has. Each other device asks ZotLit Cloud. */
export const pdfSearch = Effect.fnUntraced(function* (
  pdfTexts: Atom.Atom<PdfTextState | null>,
) {
  const reading = yield* Effect.serviceOption(PdfTextReading);
  const texts = yield* Effect.serviceOption(CloudPdfTexts);
  const cloud = Option.flatten(texts);
  if (Option.isSome(reading) || Option.isNone(cloud))
    return storedPages(pdfTexts);
  const { changes, search } = yield* makeCloudPageSearch(
    cloud.value,
    Stream.fromEventListener(window, "online"),
  );
  const status = Atom.map(Atom.make(changes), (result) =>
    Option.getOrNull(AsyncResult.value(result)),
  );
  return {
    state: Atom.map(status, (now) => now?.state ?? null),
    data: Atom.map(status, (now) => now?.checks ?? 0),
    source: (state) => (state === null ? "none" : search),
  } satisfies PdfSearch;
});
