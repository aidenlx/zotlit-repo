import { expect, it } from "vitest";

import {
  decodePages,
  decodeRecord,
  encodeRecord,
  partOfPage,
} from "./codec.ts";
import type { PageFacts, PageStructureRecord } from "./types.ts";

const page = (pageIndex: number): PageFacts => ({
  status: "read",
  view: [0, -10.5, 612, 792],
  rotate: 0,
  userUnit: 1,
  quality: { chars: 20, invisible: 1, noUnicode: 0 },
  lines: [
    {
      text: `Page ${pageIndex}`,
      sup: [[5, 6]],
      hyphenDropped: false,
      endsParagraph: true,
      box: [72.1, 700.3, 300.7, 712.2],
      font: 0,
      fontSize: 9.9,
      rotation: 0,
      baseline: 702.6,
      fill: 0xff0000,
      mcid: null,
    },
    {
      text: "soft\u{ad}",
      hyphenDropped: true,
      endsParagraph: false,
      box: [72.1, -5.3, 80, 6.6],
      font: 1,
      fontSize: 10,
      rotation: 90,
      baseline: 0.1,
      fill: null,
      mcid: 7,
    },
  ],
  tags: [{ role: "H1", parent: null, lines: [0] }],
  graphics: {
    status: "read",
    boxes: [
      { type: "d", box: [-3, 10, 500, 11] },
      { type: "i", box: [0, 0, 100, 200] },
    ],
  },
  links:
    pageIndex === 2
      ? null
      : [
          { box: [1.5, 2, 3.4, 4], target: { page: 3, x: null, y: 70.5 } },
          { box: [9, -1.2, 10, 4], target: { page: 0, x: 0, y: 700.1 } },
        ],
  dois: [{ doi: "10.1000/a", rects: [[1, 2, 3, 4]] }],
});

const record: PageStructureRecord = {
  schemaVersion: 1,
  extractorVersion: 1,
  contentHash: "hash",
  tagged: true,
  pageLabels: null,
  detectedLabels: ["i"],
  fonts: [{ name: "ABCDEF+X-Bold", family: "X", bold: true, italic: false }],
  outline: [{ title: "Start", parent: null, target: null }],
  pages: Array.from({ length: 40 }, (_, at) =>
    at === 33 ? { status: "failed" } : page(at),
  ),
};

it("gives back the record that it stored", () => {
  expect(decodeRecord(encodeRecord(record))).toEqual(record);
});

it("reads one page from its own part", () => {
  const { part, at } = partOfPage(34);
  expect(decodePages(encodeRecord(record)[part]!)[at]).toEqual(page(34));
});
