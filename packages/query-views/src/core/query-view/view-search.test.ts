import type { NoReading } from "#core/search-input/citations-text.ts";
import { describe, expect, it } from "vitest";

import { UNIT_PHRASE_TOKENS, UNIT_TERMS } from "@zotlit/db/search/limits";
import { NO_PDF_TEXT } from "@zotlit/item-query";
import type { SearchIndexState } from "@zotlit/item-query";

import {
  coverageGaps,
  matchParts,
  matchPlace,
  readMatches,
  citingCountNote,
  searchCoverageNote,
  searchHasWord,
} from "./view-search.ts";

import {
  needsPdfText,
  readingPdfsText,
} from "#core/search-input/citations-text.ts";

const MATCH = {
  kind: "annotation",
  key: "ANN2HGHT",
  field: "comment",
  pageLabel: "12",
  snippet: "…sampling bias in the review",
  ranges: [
    [1, 9],
    [22, 28],
  ],
} as const;

describe("searchHasWord", () => {
  it("is true for a search with a word or a phrase to find", () => {
    expect(searchHasWord("memory")).toBe(true);
    expect(searchHasWord('"working memory" tag:review')).toBe(true);
    expect(searchHasWord("author:Posner memory OR attention")).toBe(true);
    expect(searchHasWord("研究方法")).toBe(true);
  });

  it("is false for no search, only conditions, only excluded words and only punctuation", () => {
    expect(searchHasWord(undefined)).toBe(false);
    expect(searchHasWord("tag:review color:red")).toBe(false);
    expect(searchHasWord("-memory tag:review")).toBe(false);
    expect(searchHasWord("- ( )")).toBe(false);
  });
});

describe("readMatches", () => {
  it("keeps a match of a kind or a field that the view does not know, and leaves out an entry that is no match", () => {
    const { key: _key, ...shown } = MATCH;
    expect(
      readMatches([
        { ...MATCH, kind: "note", field: "body" },
        MATCH,
        { kind: "item", field: "title" },
      ]),
    ).toEqual([{ ...shown, kind: "note", field: "body" }, shown]);
  });

  it("gives null for a row of a view with no search words, which has no matches", () => {
    expect(readMatches(undefined)).toBeNull();
  });
});

describe("matchParts", () => {
  it("splits the snippet at the ranges that the search marked", () => {
    expect(matchParts(MATCH)).toEqual([
      { text: "…", marked: false },
      { text: "sampling", marked: true },
      { text: " bias in the ", marked: false },
      { text: "review", marked: true },
    ]);
  });
});

describe("matchPlace", () => {
  it("gives the page of a match that has a page label", () => {
    const { pageLabel, ...unpaged } = MATCH;
    expect(matchPlace(MATCH)).toContain(pageLabel);
    expect(matchPlace(unpaged)).not.toContain(pageLabel);
  });
});

describe("searchCoverageNote", () => {
  const ready = { _tag: "Ready", updating: false } as const;

  const updating = { _tag: "Ready", updating: true } as const;
  const building = { _tag: "Building", done: 1200, total: 7000 } as const;
  const unavailable = { _tag: "Unavailable", reason: "index" } as const;

  it.each([
    { items: ready, units: ready, cut: false, kind: null },
    { items: updating, units: ready, cut: false, kind: "updating" },
    { items: updating, units: ready, cut: true, kind: "cut" },
    { items: building, units: ready, cut: true, kind: "building" },
    { items: building, units: unavailable, cut: true, kind: "unavailable" },
  ])(
    "names the state that leaves out the most rows: $kind",
    ({ items, units, cut, kind }) => {
      const note = searchCoverageNote({
        indexes: [
          { index: "items", state: items, cut: false },
          { index: "units", state: units, cut },
        ],
        terms: [],
        noReading: null,
      });
      expect(note?.kind ?? null).toBe(kind);
    },
  );

  it("says what a citation lacks after what the words lack", () => {
    const note = (
      ...indexes: Parameters<typeof searchCoverageNote>[0]["indexes"]
    ) => searchCoverageNote({ indexes, terms: [], noReading: "Off" });
    const items = { index: "items", state: updating, cut: false } as const;
    const citations = {
      index: "citations",
      state: updating,
      cut: false,
    } as const;
    expect(note(citations)?.text).toBe(readingPdfsText());
    expect(note(items, citations)?.text).toBe(
      `${note(items)?.text} ${readingPdfsText()}`,
    );
    expect(note(items, { ...citations, state: NO_PDF_TEXT })).toEqual({
      kind: "unavailable",
      text: needsPdfText(),
    });
  });

  it("offers the Search index setting for an index that failed, and not for a missing part", () => {
    const unavailable = (reason: "index" | "search-tokenizer") =>
      ({ _tag: "Unavailable", reason }) as const;
    const note = (
      index: "units" | "citations",
      reason: "index" | "search-tokenizer",
    ) =>
      searchCoverageNote({
        indexes: [{ index, state: unavailable(reason), cut: false }],
        terms: [],
        noReading: null,
      })?.setting;
    expect(note("units", "index")).toBe("search-index");
    expect(note("citations", "index")).toBe("search-index");
    expect(citingCountNote(unavailable("index"), null)?.setting).toBe(
      "search-index",
    );
    expect(note("units", "search-tokenizer")).toBeUndefined();
    expect(citingCountNote(NO_PDF_TEXT, null)?.setting).toBeUndefined();
  });

  it("tells when the counts of citing papers can still change, and when the source cannot give them", () => {
    expect(citingCountNote(ready, "Off")).toBeNull();
    expect(citingCountNote(updating, "Off")?.kind).toBe("updating");
    expect(citingCountNote(NO_PDF_TEXT, "Off")?.kind).toBe("unavailable");
  });

  it("offers the setting for PDFs that are not read, only when the setting can read them", () => {
    const unread = { ...ready, unreadPdfs: 12 };
    const setting = { kind: "unread-pdfs", setting: "read-pdfs" };
    const search = (state: SearchIndexState, noReading: NoReading) =>
      searchCoverageNote({
        indexes: [{ index: "citations", state, cut: false }],
        terms: [],
        noReading,
      });
    for (const note of [citingCountNote, search]) {
      expect(note(unread, "Off")).toMatchObject(setting);
      expect(note(unread, "NoReader")?.kind).toBe("unread-pdfs");
      expect(note(unread, "NoReader")).not.toHaveProperty("setting");
      expect(note(unread, null)).toBeNull();
      expect(note(ready, "Off")).toBeNull();
    }
  });

  it("gives each lack: every index that builds with its own progress, and every cut", () => {
    const term = { text: "memory", quoted: false, excluded: false };
    const items = { index: "items", cut: false } as const;
    const units = { index: "units", cut: true } as const;
    const gaps = (
      kind: Parameters<typeof coverageGaps>[0],
      ...indexes: Parameters<typeof coverageGaps>[1]
    ) =>
      coverageGaps(kind, indexes, [[term, term], [term]]).map((gap) =>
        gap.kind === "building"
          ? [gap.index.index, gap.done, gap.total]
          : gap.kind === "cut"
            ? [gap.cut, ...gap.indexes.map(({ index }) => index)]
            : gap.kind,
      );
    expect({
      "two builds": gaps(
        "building",
        { ...items, state: { _tag: "Building", done: 3, total: 9 } },
        { ...units, state: building, cut: false },
      ),
      "a build and a cut": gaps(
        "building",
        { ...items, state: ready },
        { ...units, state: building },
      ),
      "no index and a cut": gaps(
        "unavailable",
        { ...items, state: unavailable },
        { ...units, state: ready },
      ),
      "two cuts": gaps("cut", {
        ...units,
        state: ready,
        droppedTerms: true,
        longPhrase: true,
      }),
    }).toEqual({
      "two builds": [
        ["items", 3, 9],
        ["units", 1200, 7000],
      ],
      "a build and a cut": [
        ["units", 1200, 7000],
        [{ cause: "matches" }, "units"],
      ],
      "no index and a cut": ["unavailable", [{ cause: "matches" }, "units"]],
      "two cuts": [
        [{ cause: "terms", terms: 3, limit: UNIT_TERMS }, "units"],
        [{ cause: "run", limit: UNIT_PHRASE_TOKENS }, "units"],
      ],
    });
  });
});
