import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import type { GeneratedEntry } from "@zotlit/pdf-outline";
import { generateOutline, loadOutlineModel } from "@zotlit/pdf-outline";
import { getDocument, GlobalWorkerOptions } from "@zotlit/pdfjs/lib";

import { extractPageStructure } from "./extract.ts";

GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");

const fileAt = async (url: string): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await readFile(new URL(url)));

const modelFile = (name: string) =>
  fileAt(import.meta.resolve(`@zotlit/pdf-outline/model/${name}`));

async function outlineOf(
  data: Uint8Array<ArrayBuffer>,
): Promise<GeneratedEntry[]> {
  const model = loadOutlineModel({
    wasm: await modelFile("pageline.wasm"),
    net: await modelFile("net.bin"),
    tree: await modelFile("tree.bin"),
  });
  const task = getDocument({ data, verbosity: 0 });
  try {
    const record = await extractPageStructure(await task.promise, {
      contentHash: "hash",
    });
    const steps = generateOutline(record, model);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  } finally {
    await task.destroy();
  }
}

const entry = (
  title: string,
  [pageIndex, top]: readonly [pageIndex: number, top: number],
): GeneratedEntry => ({ title, level: 1, pageIndex, top });

// The weights fit the exact values of the record, and the entries come from the worker that the model was evaluated with.
it("gives a record from which the outline model finds the headings of a paper", async () => {
  const paper = await fileAt(
    import.meta
      .resolve("../../../scripts/lib/fixture/assets/sandve-2013/sandve-2013.pdf"),
  );
  expect(await outlineOf(paper)).toEqual([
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
  ]);
});
