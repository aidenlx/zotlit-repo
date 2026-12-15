import type {
  AmbiguousCandidate,
  CandidateRow,
} from "#obsidian/citation-index/ambiguity.ts";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { candidateFilter } from "./candidates.ts";

import { candidateRow } from "#obsidian/citation-index/ambiguity.ts";

function candidate(
  overrides: Partial<AmbiguousCandidate> = {},
): AmbiguousCandidate {
  return {
    itemID: 11,
    libraryID: 1,
    key: "DOE2024",
    indexedKey: "DOE2024",
    summary: "Doe (2024): A study of citations",
    library: { selector: { type: "personal" }, libraryID: 1, name: null },
    ...overrides,
  };
}

describe("candidateRow", () => {
  it("states the Item summary, the Library, and the bare Zotero item key", () => {
    expect(candidateRow(candidate())).toEqual({
      summary: "Doe (2024): A study of citations",
      library: m.settings_library_scope_personal(),
      key: "DOE2024",
    });
  });

  it("names a group Library by the name Zotero holds for it", () => {
    const row = candidateRow(
      candidate({
        library: {
          selector: { type: "group", groupID: 7 },
          libraryID: 4,
          name: "Shared group",
        },
      }),
    );

    expect(row.library).toBe("Shared group");
  });

  it("carries no Library label when the scope no longer names one", () => {
    expect(candidateRow(candidate({ library: null })).library).toBeNull();
  });
});

describe("candidateFilter", () => {
  const row = candidateRow(
    candidate({
      library: {
        selector: { type: "group", groupID: 7 },
        libraryID: 4,
        name: "Shared group",
      },
    }),
  );

  const matches = (row: CandidateRow, query: string) =>
    candidateFilter(query)(row);

  it("keeps every candidate while the filter is empty", () => {
    expect(matches(row, "  ")).toBe(true);
  });

  it("matches the summary, the Library name, and the bare Zotero item key", () => {
    expect(matches(row, "study")).toBe(true);
    expect(matches(row, "shared")).toBe(true);
    expect(matches(row, "doe2024")).toBe(true);
    expect(matches(row, "roe")).toBe(false);
  });

  it("matches a query that ignores accents, in either direction", () => {
    const accented = candidateRow(
      candidate({ summary: "Müller (2024): Łódź and the Straße" }),
    );
    const plain = candidateRow(candidate({ summary: "Muller (2024)" }));
    expect(matches(accented, "muller")).toBe(true);
    expect(matches(accented, "lodz")).toBe(true);
    expect(matches(accented, "strasse")).toBe(true);
    expect(matches(plain, "Müller")).toBe(true);
  });
});
