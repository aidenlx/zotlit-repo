import { expect, it } from "vitest";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";

import { pdfFooter, searchesPdfs } from "./pdf-note.ts";

const COUNTS = { searchable: 8, noText: 1, unreadFileMissing: 4 };

it("has the kind of the PDF pages only when a PDF can have a text, and says below the matches what is missing", () => {
  const of = (pdfs: PdfTextState | null) => ({
    kind: searchesPdfs(pdfs),
    withMatches: pdfFooter(pdfs, true),
    withNone: pdfFooter(pdfs, false),
  });
  const noText = { _tag: "NoReader", searchable: 0 } as const;
  const oldTexts = { _tag: "NoReader", searchable: 8 } as const;
  const offNoText = { _tag: "Off", searchable: 0 } as const;
  const offOldTexts = { _tag: "Off", searchable: 8 } as const;
  const preparing = { _tag: "Preparing", done: 9, total: 12 };
  expect({
    "no PDF text here": of(null),
    "no Reader, no text": of(noText),
    "no Reader, earlier texts": of(oldTexts),
    "off, no text": of(offNoText),
    "off, earlier texts": of(offOldTexts),
    preparing: of({ _tag: "Preparing", waiting: 3, ...COUNTS }),
    "done, files missing": of({ _tag: "Done", ...COUNTS }),
    "done, no file missing": of({
      _tag: "Done",
      ...COUNTS,
      unreadFileMissing: 0,
    }),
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
    preparing: { kind: true, withMatches: preparing, withNone: preparing },
    "done, files missing": {
      kind: true,
      withMatches: { _tag: "FileMissing", count: 4 },
      withNone: null,
    },
    "done, no file missing": { kind: true, withMatches: null, withNone: null },
  });
});
