import type {
  QueryViewResult,
  QueryViewRow,
  QueryViewValue,
} from "#worker/item-query/query-view.ts";
import { describe, expect, it } from "vitest";

import {
  annotationKeys,
  moreHitsRequest,
  readAnswer,
  withMoreHits,
} from "./answer.ts";
import { askOf } from "./model.ts";

const ASK = askOf({ typed: "attention", kinds: [], sort: "relevance" });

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

describe("the two reads of one answer", () => {
  it("asks for the annotations of the matches in the Library of their paper, and puts each mark in the field that matched", () => {
    expect(annotationKeys([GROUP_PAPER])).toEqual(["ANNTEXT2g7", "ANNCMNT2g7"]);
    const [paper] = readAnswer(ASK, result([GROUP_PAPER]), {
      annotations: ANNOTATIONS,
      pdfPages: "none",
      withoutFile: new Set(),
    }).papers;
    expect(paper).toMatchObject({
      key: "PAPER222g7",
      title: { text: "Attention in the brain", ranges: [[0, 9]] },
      meta: { creators: "Posner, Petersen", year: 1990 },
      pdf: true,
      matchCount: 5,
      listed: 3,
      exhausted: false,
      hits: [
        {
          kind: "annotation",
          key: "ANNTEXT2g7",
          color: "#ffd400",
          text: { text: "…attention moves", ranges: [[1, 10]] },
          comment: { text: "Key result", ranges: [] },
          pageLabel: "26",
          pageIndex: 25,
          attachmentKey: "PDF22222g7",
        },
        {
          key: "ANNCMNT2g7",
          text: { text: "Orienting to visual locations", ranges: [] },
          comment: { text: "the attention network", ranges: [[4, 13]] },
        },
      ],
    });
  });

  it("leaves out an annotation that Zotero deleted between the two reads", () => {
    const [paper] = readAnswer(ASK, result([GROUP_PAPER]), {
      annotations: result([ANNOTATIONS.rows![0]!]),
      pdfPages: "none",
      withoutFile: new Set(),
    }).papers;
    expect(paper!.hits.map(({ key }) => key)).toEqual(["ANNTEXT2g7"]);
  });
});

describe("Show more", () => {
  const page = (pageIndex: number, pageLabel: string) => ({
    ...match(["page", "PDF22222", "page"], "attention", [[0, 9]]),
    pageIndex,
    pageLabel,
    anchor: {
      exact: "attention",
      prefix: "",
      suffix: "",
      terms: ["attention"],
      hint: { kind: "pdf", pageIndex, at: 0 },
    },
  });

  it("lists the pages of the PDFs after the first hits, and stops at the count of the paper", () => {
    const shown = readAnswer(ASK, result([GROUP_PAPER]), {
      annotations: ANNOTATIONS,
      pdfPages: "none",
      withoutFile: new Set(),
    });
    const paper = shown.papers[0]!;
    const after = (pages: readonly QueryViewValue[]) =>
      withMoreHits(shown, {
        paper: paper.key,
        asked: moreHitsRequest(shown, paper),
        result: result([
          {
            ...GROUP_PAPER,
            values: {
              matchCount: 5,
              matches: [
                ...(GROUP_PAPER.values.matches as readonly QueryViewValue[]),
                ...pages,
              ],
            },
          },
        ]),
        annotations: ANNOTATIONS,
        withoutFile: new Set(),
      }).papers[0]!;
    expect(after([page(6, "31")])).toMatchObject({
      listed: 4,
      exhausted: false,
      hits: [
        { key: "ANNTEXT2g7" },
        { key: "ANNCMNT2g7" },
        {
          kind: "page",
          attachmentKey: "PDF22222g7",
          pageIndex: 6,
          pageLabel: "31",
        },
      ],
    });
    const whole = after([
      page(6, "31"),
      { ...page(7, "32"), quality: "broken-cmap" },
    ]);
    expect(whole).toMatchObject({ listed: 5, exhausted: true });
    expect(
      whole.hits.map((hit) => hit.kind === "page" && hit.isGarbled),
    ).toEqual([false, false, false, true]);
  });
});
