import type {
  CitationOccurrence,
  ReferenceSource,
} from "#obsidian/citation-index/service.ts";
import type { ReferenceEntry } from "#obsidian/references/entries.ts";
import { describe, expect, it } from "vitest";

import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  copyBlockedReason,
  documentPresentationBody,
  documentPresentationTitle,
  referenceBodyText,
  referencePresentation,
  referencesListPresentation,
} from "./References.tsx";

const occurrence: CitationOccurrence = {
  kind: "citekey",
  raw: "key",
  position: {
    start: { line: 0, col: 0, offset: 0 },
    end: { line: 0, col: 4, offset: 4 },
  },
};

const source: ReferenceSource = {
  csl: { id: "ref-book", type: "book", title: "Book" },
  summary: "Rivers (2020): Book",
  citationSummary: "Rivers (2020)",
  itemKey: "BOOK0001",
  itemID: 1,
  groupID: null,
  citekey: "rivers2020",
  linkpath: "notes/BOOK0001",
  attachments: [],
};

describe("References presentation", () => {
  it.each([
    [
      { kind: "minimal" } as const,
      { numbered: true, serials: false, guttered: true },
    ],
    [
      {
        kind: "bibliography",
        hasEntryMarkers: false,
        entrySerials: false,
      } as const,
      { numbered: false, serials: false, guttered: false },
    ],
    [
      {
        kind: "bibliography",
        hasEntryMarkers: true,
        entrySerials: false,
      } as const,
      { numbered: false, serials: false, guttered: true },
    ],
    [
      {
        kind: "bibliography",
        hasEntryMarkers: false,
        entrySerials: true,
      } as const,
      { numbered: false, serials: true, guttered: true },
    ],
  ])("derives the list gutter for %o", (mode, expected) => {
    expect(referencesListPresentation(mode)).toEqual(expected);
  });

  it("uses the formatted marker before an Entry Serial", () => {
    const entry: ReferenceEntry = {
      id: "BOOK0001",
      refNumber: 1,
      occurrences: [occurrence],
      kind: "rendered",
      source,
      linkpath: source.linkpath,
      serial: 7,
      marker: [{ t: "Str", c: "[1]" }],
      content: [{ t: "Str", c: "Book" }],
    };

    expect(
      referencePresentation(entry, {
        numbered: false,
        serials: true,
        pending: false,
      }),
    ).toMatchObject({
      gutter: [{ t: "Str", c: "[1]" }],
      warning: false,
      noteDisabled: false,
      source,
    });
  });

  it.each([
    {
      kind: "summary",
      entry: {
        id: "BOOK0001",
        refNumber: 3,
        occurrences: [occurrence],
        kind: "summary",
        source,
        linkpath: source.linkpath,
      } satisfies ReferenceEntry,
      gutter: 3,
      warning: false,
    },
    {
      kind: "unrendered",
      entry: {
        id: "BOOK0001",
        refNumber: 3,
        occurrences: [occurrence],
        kind: "unrendered",
        source,
        linkpath: source.linkpath,
      } satisfies ReferenceEntry,
      gutter: "⚠",
      warning: true,
    },
    {
      kind: "missing",
      entry: {
        id: "GONE0001",
        refNumber: 3,
        occurrences: [occurrence],
        kind: "missing",
        linkpath: "notes/GONE0001",
      } satisfies ReferenceEntry,
      gutter: "⚠",
      warning: true,
    },
    {
      kind: "malformed",
      entry: {
        id: "malformed:0",
        occurrences: [{ ...occurrence, kind: "wikilink" }],
        kind: "malformed",
      } satisfies ReferenceEntry,
      gutter: "⚠",
      warning: true,
    },
  ])("presents a $kind entry", ({ entry, gutter, warning }) => {
    expect(
      referencePresentation(entry, {
        numbered: true,
        serials: false,
        pending: false,
      }),
    ).toMatchObject({ gutter, warning });
  });

  it("distinguishes pending and unresolved citekeys", () => {
    const entry: ReferenceEntry = {
      id: "@doe2024",
      refNumber: 1,
      occurrences: [occurrence],
      kind: "unresolved",
      citekey: "doe2024",
    };

    expect(referenceBodyText(entry, true)).toBe(
      m.references_citekey_pending({ citekey: "doe2024" }),
    );
    expect(
      referencePresentation(entry, {
        numbered: true,
        serials: false,
        pending: true,
      }),
    ).toMatchObject({ gutter: "…", warning: false, noteDisabled: true });
    expect(referenceBodyText(entry, false)).toBe(
      m.references_citekey_unresolved({ citekey: "doe2024" }),
    );
    expect(
      referencePresentation(entry, {
        numbered: true,
        serials: false,
        pending: false,
      }),
    ).toMatchObject({ gutter: "⚠", warning: true, noteDisabled: true });
  });

  it("names malformed Citation Fragments", () => {
    const entry: ReferenceEntry = {
      id: "malformed:0",
      occurrences: [{ ...occurrence, kind: "wikilink" }],
      kind: "malformed",
    };
    expect(referenceBodyText(entry, false)).toBe(
      m.references_citation_fragment_invalid(),
    );
  });
});

describe("References diagnostics", () => {
  it.each([
    ["no-note", "Open a note to copy its bibliography"],
    ["no-references", "The active note cites nothing to copy"],
    ["pending", "Wait for the references to finish formatting"],
    ["scan-failed", "ZotLit could not read the citations of this note"],
    ["unavailable", "Bibliography formatting is unavailable"],
    ["failed", "Bibliography formatting failed"],
    ["errors", "Fix the reference errors to copy the bibliography"],
  ] as const)("explains the %s copy block", (reason, message) => {
    expect(copyBlockedReason(reason)).toBe(message);
  });

  it("presents the Imported Note Profile recovery diagnostic", () => {
    const failure = {
      kind: "unusable" as const,
      property: "profile" as const,
      diagnostic: unknownProfileDiagnostic("Missing (Qw8Er5Ty2Ui9)"),
      target: "Imported/Orphan.md",
    };

    expect(documentPresentationTitle(failure)).toBe(
      m.references_document_profile_failed_title(),
    );
    expect(documentPresentationBody(failure)).toContain("Imported/Orphan.md");
  });
});
