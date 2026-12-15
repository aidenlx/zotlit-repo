import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { readerEngine } from "./engine.ts";

import { fakePdfEngine, fakeReaderApi } from "#__fixtures__/pdf-engine.ts";

it("draws with the Reader's engine and borrows its pages on the pdf.js build that this repository ships in ZotLit Reader", async () => {
  const { commit } = JSON.parse(
    await readFile(
      resolve(
        await getWorkspaceRoot(import.meta.dirname),
        "packages/pdfjs/provenance.json",
      ),
      "utf8",
    ),
  ) as { readonly commit: string };
  const api = fakeReaderApi(
    fakePdfEngine(async () => {
      throw new Error("This test loads no document");
    }),
    commit,
  );

  expect(
    readerEngine(api),
    "a new pdf.js build needs an entry in TESTED_READER_PDFJS_BUILDS once crop.test.ts passes on it",
  ).toMatchObject({ id: `zotlit-reader:${commit}`, borrows: true });
});
