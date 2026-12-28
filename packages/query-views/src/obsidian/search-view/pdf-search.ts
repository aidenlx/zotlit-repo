import { Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import { CloudPdfTexts } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";

import type { CloudPageSearch } from "./cloud-pages.ts";
import { makeCloudPageSearch } from "./cloud-pages.ts";
import type { SearchedPdfs } from "./pdf-note.ts";
import { searchesPdfs } from "./pdf-note.ts";
import type { PageSource } from "./runner.ts";

export interface PdfSearch {
  readonly state: Atom.Atom<SearchedPdfs | null>;
  readonly revision: Atom.Atom<unknown>;
  readonly cloudPages: CloudPageSearch["lastPagesFor"];
  source(state: SearchedPdfs | null): PageSource;
}

const onDevicePages = (
  pdfTexts: Atom.Atom<PdfTextState | null>,
): PdfSearch => ({
  state: pdfTexts,
  revision: pdfTexts,
  cloudPages: () => null,
  source: (state) => (searchesPdfs(state) ? "on-device" : "none"),
});

export const pdfSearch = Effect.fnUntraced(function* (
  pdfTexts: Atom.Atom<PdfTextState | null>,
) {
  const reading = yield* Effect.serviceOption(PdfTextReading);
  const texts = yield* Effect.serviceOption(CloudPdfTexts);
  const cloud = Option.flatten(texts);
  if (Option.isSome(reading) || Option.isNone(cloud))
    return onDevicePages(pdfTexts);
  const { userReturns } = yield* LibrarySource;
  const zotero = yield* AccountZotero;
  const pageClosed = Option.match(zotero, {
    onNone: () => Stream.empty,
    onSome: (account) => account.pageClosed,
  });
  const { changes, search, lastPagesFor } = yield* makeCloudPageSearch(
    cloud.value,
    Stream.merge(userReturns, pageClosed),
  );
  const status = Atom.map(Atom.make(changes), (result) =>
    Option.getOrNull(AsyncResult.value(result)),
  );
  return {
    state: Atom.map(status, (now) => now?.state ?? null),
    revision: Atom.map(status, (now) => now?.revision ?? 0),
    cloudPages: lastPagesFor,
    source: (state) => (state === null ? "none" : search),
  } satisfies PdfSearch;
});
