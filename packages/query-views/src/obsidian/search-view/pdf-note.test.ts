import { expect, it } from "vitest";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";

import type { SearchedPdfs } from "./pdf-note.ts";
import { pdfFooter, pdfNoteText, searchesPdfs } from "./pdf-note.ts";

const DONE = {
  _tag: "On",
  searchable: 8,
  unindexed: 0,
  unread: 0,
  noText: 1,
  fileMissing: 4,
} as const;

it("has the kind of the PDF pages only when a PDF can have a text, and says below the matches what is missing", () => {
  const of = (pdfs: PdfTextState | null) => ({
    kind: searchesPdfs(pdfs),
    withMatches: pdfFooter(pdfs, true),
    withNone: pdfFooter(pdfs, false),
  });
  const noText = { _tag: "NoReader", searchable: 0, unindexed: 0 } as const;
  const oldTexts = { _tag: "NoReader", searchable: 8, unindexed: 0 } as const;
  const offNoText = { _tag: "Off", searchable: 0, unindexed: 0 } as const;
  const offOldTexts = { _tag: "Off", searchable: 8, unindexed: 0 } as const;
  const preparing = { _tag: "Preparing", done: 9, total: 12 };
  expect({
    "no PDF text here": of(null),
    "no Reader, no text": of(noText),
    "no Reader, earlier texts": of(oldTexts),
    "off, no text": of(offNoText),
    "off, earlier texts": of(offOldTexts),
    "off, texts wait for the index": of({ ...offNoText, unindexed: 3 }),
    "PDFs to read and texts wait": of({ ...DONE, unindexed: 1, unread: 2 }),
    "done, files missing": of(DONE),
    "done, no file missing": of({ ...DONE, fileMissing: 0 }),
  }).toEqual({
    "no PDF text here": { kind: false, withMatches: null, withNone: null },
    "no Reader, no text": { kind: false, withMatches: noText, withNone: null },
    "no Reader, earlier texts": {
      kind: true,
      withMatches: oldTexts,
      withNone: null,
    },
    "off, no text": { kind: false, withMatches: offNoText, withNone: null },
    "off, earlier texts": {
      kind: true,
      withMatches: offOldTexts,
      withNone: null,
    },
    "off, texts wait for the index": {
      kind: true,
      withMatches: { _tag: "Preparing", done: 0, total: 3 },
      withNone: { _tag: "Preparing", done: 0, total: 3 },
    },
    "PDFs to read and texts wait": {
      kind: true,
      withMatches: preparing,
      withNone: preparing,
    },
    "done, files missing": {
      kind: true,
      withMatches: { _tag: "FileMissing", count: 4 },
      withNone: null,
    },
    "done, no file missing": { kind: true, withMatches: null, withNone: null },
  });
});

it("offers the PDF pages of ZotLit Cloud only while it can find them, and says one time why it cannot", () => {
  const of = (pdfs: SearchedPdfs) => ({
    kind: searchesPdfs(pdfs),
    withMatches: pdfFooter(pdfs, true)?._tag ?? null,
    withNone: pdfFooter(pdfs, false)?._tag ?? null,
    note: pdfNoteText(pdfs) !== null,
  });
  const why = (_tag: string) => ({
    kind: false,
    withMatches: _tag,
    withNone: null,
    note: true,
  });
  const progress = (_tag: string | null) => ({
    kind: true,
    withMatches: _tag,
    withNone: _tag,
    note: false,
  });
  expect(of({ _tag: "CloudReady" })).toEqual(progress(null));
  expect(of({ _tag: "CloudSearching" })).toEqual(progress("Searching"));
  expect(of({ _tag: "CloudPreparing", done: 1, total: 2 })).toEqual(
    progress("Preparing"),
  );
  for (const _tag of [
    "CloudOff",
    "CloudNoZotero",
    "CloudNoPlan",
    "CloudOffline",
    "CloudFailed",
  ] as const)
    expect(of({ _tag })).toEqual(why(_tag));
});
