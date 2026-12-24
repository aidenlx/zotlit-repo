import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import type { PageStructureRecord } from "@zotlit/db/pdf-record";

import {
  countedContentsRecord,
  denseRecord,
  linkedContentsRecord,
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

it("keeps the page numbers after a page that is not read", () => {
  const tagged = taggedRecord();
  expect(
    outlineOf({ ...tagged, pages: [{ status: "failed" }, ...tagged.pages] }),
  ).toEqual([entry("A heading that only the tag tells", [1, 740])]);
});

it("follows the links of a printed table of contents", () => {
  expect(outlineOf(linkedContentsRecord())).toEqual([
    entry("1 First steps", [3, 740]),
    entry("1.1 Tools of the trade", [10, 740], 2),
    entry("2 Further work", [30, 740]),
  ]);
});

it("counts the pages from 1 when the record has no labels", () => {
  expect(
    outlineOf(countedContentsRecord()).filter(
      ({ title }) => title === "Further work",
    ),
  ).toEqual([entry("Further work", [40, 740])]);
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
