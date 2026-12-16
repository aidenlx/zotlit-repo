import type {
  QueryViewResult,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import {
  annotationKeys,
  hitsRequest,
  MORE_HITS,
  moreHitsRequest,
  PAPERS_PAGE,
  papersRequest,
  readAnswer,
  withMoreHits,
} from "./answer.ts";
import type { Ask } from "./model.ts";

const ask = (text: string, sort: Ask["sort"] = "relevance"): Ask => ({
  text,
  kinds: [],
  sort,
});

const result = (rows: readonly QueryViewRow[]): QueryViewResult => ({
  libraries: [],
  query: { filter: null, fields: [], sort: [], limit: null },
  returnedCount: rows.length,
  matchedCount: rows.length,
  truncated: false,
  warnings: [],
  rows,
});

const match = (
  [kind, key, field]: [kind: string, key: string, field: string],
  snippet: string,
  ranges: [number, number][],
) => ({ kind, key, field, snippet, ranges });

const GROUP_PAPER: QueryViewRow = {
  indexedKey: "PAPER222g7",
  values: {
    title: "Attention in the brain",
    creatorLine: {
      shortNames: ["Posner", "Petersen"],
      fullNames: [],
      count: 2,
    },
    "date.year": 1990,
    "attachments[].fileType": ["pdf"],
    matchCount: 5,
    matches: [
      match(["item", "PAPER222", "title"], "Attention in the brain", [[0, 9]]),
      {
        ...match(["annotation", "ANNTEXT2", "text"], "…attention moves", [
          [1, 10],
        ]),
        pageLabel: "26",
      },
      match(["annotation", "ANNCMNT2", "comment"], "the attention network", [
        [4, 13],
      ]),
    ],
  },
};

const annotation = (
  indexedKey: string,
  values: QueryViewRow["values"],
): QueryViewRow => ({
  indexedKey,
  values: {
    color: "#ffd400",
    colorName: "yellow",
    pageIndex: 25,
    pageLabel: "26",
    "attachment.indexedKey": "PDF22222g7",
    ...values,
  },
});

const ANNOTATIONS = result([
  annotation("ANNTEXT2g7", {
    text: "Shifts of attention moves the eyes",
    comment: "Key result",
  }),
  annotation("ANNCMNT2g7", {
    text: "Orienting to visual locations",
    comment: "the attention network",
  }),
]);

describe("papersRequest", () => {
  it("asks for the matches only when the search has a word, which the engine needs for them", () => {
    expect(papersRequest(ask("attention")).fields).toEqual([
      "title",
      "creatorLine",
      "date.year",
      "attachments[].fileType",
      "matches",
      "matchCount",
    ]);
    expect(papersRequest(ask("tag:method")).fields).toEqual([
      "title",
      "creatorLine",
      "date.year",
      "attachments[].fileType",
    ]);
  });

  it("reads the kinds that the view shows, narrowed to the pressed chips, only when the search has a word", () => {
    const pressed: Ask = { ...ask("attention"), kinds: ["annotation"] };
    expect(papersRequest(pressed).searchKinds).toEqual(["annotation"]);
    expect(papersRequest(ask("attention")).searchKinds).toEqual([
      "item",
      "annotation",
      "abstract",
    ]);
    expect(
      papersRequest({ ...pressed, text: "tag:method" }),
    ).not.toHaveProperty("searchKinds");
  });

  it("reads relevance with no sort, the sort of the settings otherwise, and one page of papers at a time", () => {
    expect(papersRequest(ask("attention"))).not.toHaveProperty("sort");
    expect(papersRequest(ask("attention", "added")).sort).toEqual([
      { field: "dateAdded", direction: "desc" },
    ]);
    expect(papersRequest(ask("attention"), { page: 2 })).toMatchObject({
      limit: PAPERS_PAGE * 3,
      rowsFrom: PAPERS_PAGE * 2,
    });
  });
});

describe("the two reads of one answer", () => {
  it("reads the annotations of the shown matches by their Indexed Keys, with the Library of their paper", () => {
    const keys = annotationKeys([GROUP_PAPER]);
    expect(keys).toEqual(["ANNTEXT2g7", "ANNCMNT2g7"]);
    expect(hitsRequest(keys)).toMatchObject({
      from: "annotations",
      filter: '["ANNTEXT2g7","ANNCMNT2g7"].contains(indexedKey)',
      limit: null,
    });
  });

  it("marks the title, and gives each annotation its text, comment, color and page with the mark in the field that matched", () => {
    const shown = readAnswer(
      ask("attention"),
      result([GROUP_PAPER]),
      ANNOTATIONS,
    );
    const [paper] = shown.papers;
    expect(paper).toMatchObject({
      key: "PAPER222g7",
      title: { text: "Attention in the brain", ranges: [[0, 9]] },
      meta: { creators: "Posner, Petersen", year: 1990 },
      pdf: true,
      matchCount: 5,
      listed: 3,
      exhausted: false,
    });
    expect(paper!.hits).toEqual([
      {
        kind: "annotation",
        key: "ANNTEXT2g7",
        color: "#ffd400",
        colorName: "yellow",
        text: { text: "…attention moves", ranges: [[1, 10]] },
        comment: { text: "Key result", ranges: [] },
        pageLabel: "26",
        pageIndex: 25,
        attachmentKey: "PDF22222g7",
      },
      expect.objectContaining({
        key: "ANNCMNT2g7",
        text: { text: "Orienting to visual locations", ranges: [] },
        comment: { text: "the attention network", ranges: [[4, 13]] },
      }),
    ]);
  });

  it("lists an abstract match as a hit, and leaves out an annotation that the second read did not find", () => {
    const paper: QueryViewRow = {
      indexedKey: "BOOK2222",
      values: {
        title: "A book",
        matchCount: 2,
        matches: [
          match(["abstract", "BOOK2222", "abstract"], "…selective attention…", [
            [11, 20],
          ]),
          match(["annotation", "GONE2222", "text"], "attention", [[0, 9]]),
        ],
      },
    };
    const shown = readAnswer(ask("attention"), result([paper]), result([]));
    expect(shown.papers[0]!.hits).toEqual([
      {
        kind: "abstract",
        key: "BOOK2222",
        text: { text: "…selective attention…", ranges: [[11, 20]] },
      },
    ]);
    expect(shown.papers[0]!.exhausted).toBe(true);
  });
});

describe("a match of a kind that the view does not know", () => {
  it("lists it as a hit of one line with its marks", () => {
    const paper: QueryViewRow = {
      indexedKey: "NOTED222",
      values: {
        title: "A paper with a note",
        matchCount: 1,
        matches: [
          match(["note", "NOTE2222", "note"], "…the attention of the reader…", [
            [5, 14],
          ]),
        ],
      },
    };
    const shown = readAnswer(ask("attention"), result([paper]), null);
    expect(shown.papers[0]!.hits).toEqual([
      {
        kind: "match",
        key: "NOTE2222",
        text: { text: "…the attention of the reader…", ranges: [[5, 14]] },
      },
    ]);
  });
});

describe("Show more", () => {
  it("asks the annotations of the paper with the search, past the ones it shows", () => {
    const paper = readAnswer(
      ask("attention"),
      result([GROUP_PAPER]),
      ANNOTATIONS,
    ).papers[0]!;
    expect(moreHitsRequest(ask("attention"), paper)).toMatchObject({
      from: "annotations",
      search: "attention",
      filter: 'item.indexedKey == "PAPER222g7"',
      limit: 2 + MORE_HITS,
    });
  });

  it("adds the annotations that the paper does not list yet, and stops when the read had fewer than it asked for", () => {
    const shown = readAnswer(
      ask("attention"),
      result([GROUP_PAPER]),
      ANNOTATIONS,
    );
    const paper = shown.papers[0]!;
    const asked = moreHitsRequest(shown.ask, paper);
    const next = withMoreHits(shown, {
      paper: paper.key,
      asked,
      result: result([
        ANNOTATIONS.rows![0]!,
        annotation("ANNMORE2g7", {
          text: "Attention selects",
          comment: "",
          matches: [
            match(["annotation", "ANNMORE2", "text"], "Attention selects", [
              [0, 9],
            ]),
          ],
        }),
      ]),
    });
    expect(next.papers[0]!.hits.map((hit) => hit.key)).toEqual([
      "ANNTEXT2g7",
      "ANNCMNT2g7",
      "ANNMORE2g7",
    ]);
    expect(next.papers[0]).toMatchObject({ listed: 4, exhausted: true });
  });

  it("keeps Show more after a read that filled the page it asked for", () => {
    const shown = readAnswer(
      ask("attention"),
      result([GROUP_PAPER]),
      ANNOTATIONS,
    );
    const paper = shown.papers[0]!;
    const rows = [
      ANNOTATIONS.rows![0]!,
      annotation("ANNMORE2g7", { text: "Attention selects", comment: "" }),
    ];
    const next = withMoreHits(shown, {
      paper: paper.key,
      asked: { ...moreHitsRequest(shown.ask, paper), limit: rows.length },
      result: result(rows),
    });
    expect(next.papers[0]).toMatchObject({ listed: 4, exhausted: false });
  });
});
