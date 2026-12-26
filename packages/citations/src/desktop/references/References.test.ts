import type { CitationOccurrence } from "#obsidian/citation-index/service.ts";
import type { ReferenceEntry } from "#obsidian/references/entries.ts";
import { describe, expect, it } from "vitest";

import { referencePresentation } from "./References.tsx";

const occurrence: CitationOccurrence = {
  kind: "citekey",
  raw: "key",
  position: {
    start: { line: 0, col: 0, offset: 0 },
    end: { line: 0, col: 4, offset: 4 },
  },
};

describe("References presentation", () => {
  it("distinguishes pending and unresolved citekeys", () => {
    const entry: ReferenceEntry = {
      id: "@doe2024",
      refNumber: 1,
      occurrences: [occurrence],
      kind: "unresolved",
      citekey: "doe2024",
    };

    expect(
      referencePresentation(entry, {
        numbered: true,
        serials: false,
        pending: true,
        unreadable: "unreadable",
      }),
    ).toMatchObject({ gutter: "…", warning: false, noteDisabled: true });
    expect(
      referencePresentation(entry, {
        numbered: true,
        serials: false,
        pending: false,
        unreadable: "unreadable",
      }),
    ).toMatchObject({ gutter: "⚠", warning: true, noteDisabled: true });
  });
});
