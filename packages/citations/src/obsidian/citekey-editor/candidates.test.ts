import type {
  AmbiguousCandidate,
  CandidateRow,
} from "#obsidian/citation-index/ambiguity.ts";
import { describe, expect, it } from "vitest";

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
