import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import type { PageStructureRecord } from "@zotlit/db/pdf-record";

import {
  denseRecord,
  linkedContentsRecord,
  paperRecord,
  taggedRecord,
} from "./__fixtures__/records.ts";
import type { GeneratedEntry } from "./index.ts";
import { generateOutline, loadOutlineModel } from "./index.ts";

const modelFile = async (name: string): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await readFile(new URL(`../model/${name}`, import.meta.url)));

const FILES = {
  wasm: await modelFile("pageline.wasm"),
  net: await modelFile("net.bin"),
  tree: await modelFile("tree.bin"),
};
const MODEL = loadOutlineModel(FILES);

function outlineOf(record: PageStructureRecord): GeneratedEntry[] {
  const steps = generateOutline(record, MODEL);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

const entry = (
  title: string,
  [pageIndex, top]: readonly [pageIndex: number, top: number],
  level = 1,
): GeneratedEntry => ({ title, level, pageIndex, top });

// The entries come from the worker that the model was evaluated with.
const PAPER_FROM_PAGE_3 = [
  entry("Rule 7: Always Store Raw Data behind Plots", [2, 540.5]),
  entry(
    "Rule 8: Generate Hierarchical Analysis Output, Allowing Layers of Increasing Detail to Be Inspected",
    [2, 165.5],
  ),
  entry("Rule 9: Connect Textual Statements to Underlying", [2, 425.5]),
  entry("Results", [2, 401.6]),
  entry(
    "Rule 10: Provide Public Access to Scripts, Runs, and Results",
    [2, 419.4],
  ),
  entry("References", [3, 718.4]),
];

it("finds the headings of a paper", async () => {
  expect(outlineOf(await paperRecord())).toEqual([
    entry(
      "Rule 1: For Every Result, Keep Track of How It Was Produced",
      [1, 654.5],
    ),
    entry("Rule 2: Avoid Manual Data Manipulation Steps", [1, 158.6]),
    entry(
      "Rule 3: Archive the Exact Versions of All External Programs Used",
      [1, 549.2],
    ),
    entry("Rule 4: Version Control All Custom Scripts", [1, 232.3]),
    entry(
      "Rule 5: Record All Intermediate Results, When Possible in Standardized Formats",
      [1, 538.5],
    ),
    entry(
      "Rule 6: For Analyses That Include Randomness, Note Underlying Random Seeds",
      [1, 191.2],
    ),
    ...PAPER_FROM_PAGE_3,
  ]);
});

it("keeps the page numbers after a page that is not read", async () => {
  const paper = await paperRecord();
  expect(
    outlineOf({ ...paper, pages: paper.pages.with(1, { status: "failed" }) }),
  ).toEqual(PAPER_FROM_PAGE_3);
});

it("follows the links of a printed table of contents", () => {
  expect(outlineOf(linkedContentsRecord())).toEqual([
    entry("1 First steps", [3, 740]),
    entry("1.1 Tools of the trade", [10, 740], 2),
    entry("2 Further work", [30, 740]),
  ]);
});

it("takes a heading from its structure tag", () => {
  expect(outlineOf(taggedRecord())).toEqual([
    entry("A heading that only the tag tells", [0, 740]),
  ]);
});

it.each([
  { lines: 300, blocks: 6 },
  { lines: 1100, blocks: 13 },
])("reads a page of $lines lines", ({ lines, blocks }) => {
  expect(outlineOf(denseRecord(lines))).toEqual(
    Array.from({ length: blocks }, (_, index) =>
      entry(`${index + 1}. Block of data`, [0, 760]),
    ),
  );
});

it("refuses a model of another width", () => {
  expect(() =>
    loadOutlineModel({
      ...FILES,
      net: widerNet(FILES.net),
      tree: withWidth(FILES.tree, WIDER),
    }),
  ).toThrow("The outline model reads 130 columns, and a line has 124");
});

const WIDER = 130;
const WIDTH_OFFSET = 4;

function withWidth(file: Uint8Array, width: number): Uint8Array {
  const wider = file.slice();
  new DataView(wider.buffer).setUint32(WIDTH_OFFSET, width, true);
  return wider;
}

/** Six more columns: a mean and a scale of each, and their weights in the first layer. */
function widerNet(net: Uint8Array): Uint8Array {
  const added = WIDER - 124;
  const meanEnd = 8 + 124 * 4;
  const scaleEnd = meanEnd + 124 * 4;
  const firstWeights = scaleEnd + 96 * 4;
  return withWidth(
    new Uint8Array([
      ...net.subarray(0, meanEnd),
      ...net.subarray(meanEnd, meanEnd + added * 4),
      ...net.subarray(meanEnd, scaleEnd),
      ...net.subarray(meanEnd, meanEnd + added * 4),
      ...net.subarray(scaleEnd, firstWeights),
      ...new Uint8Array(added * 96),
      ...net.subarray(firstWeights),
    ]),
    WIDER,
  );
}
