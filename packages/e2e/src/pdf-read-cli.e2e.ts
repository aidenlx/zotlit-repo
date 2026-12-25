import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { e2eFixture, e2eVaultPath } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand, readUntil } from "./obsidian-cli.ts";
import { reloadWindow } from "./window-reload.ts";

const PAPER = ITEMS.find(({ key }) => key === "RUGIER24")!;
const PDF = ATTACHMENTS.find(({ key }) => key === "RGRPDF24")!;

/** The paper says this on its last page, and nowhere in its Zotero record. */
const LAST_PAGE_WORD = { page: 7, word: "networks" };

const ON_SECOND_PAGE = {
  annotation: ANNOTATIONS.find(({ key }) => key === "FDRFQ7C2")!,
  page: 2,
  words: "Do Not Trust the",
};

/** The Fixture has no file for this PDF. */
const OUTLINED_PDF = ATTACHMENTS.find(({ key }) => key === "MISSLNK2")!;

interface PdfReadAnswer {
  readonly ok: boolean;
  readonly continue: string | null;
  readonly pages: readonly {
    readonly pdfPage: number;
    readonly pageLabel: string | null;
    readonly text: string;
  }[];
  readonly outline?: readonly {
    readonly level: number;
    readonly title: string;
    readonly pdfPage: number | null;
    readonly pageLabel: string | null;
  }[];
  readonly annotation?: { readonly indexedKey: string };
  readonly diagnostic?: { readonly code: string };
}

const command = async <T>(name: string, args: Record<string, string>) =>
  JSON.parse(await cliCommand(run.vaultId, name, { args })) as T;

const readPdf = (args: Record<string, string>) =>
  readUntil(
    () => command<PdfReadAnswer>("zotlit:read", args),
    ({ diagnostic }) => diagnostic?.code !== "still-reading",
    { what: "the text of the PDF", tries: 120 },
  );

describe("the text of a PDF on the command line", () => {
  registerEndToEndRunHooks();

  it("leads from a search to the page of the paper that has the answer", async () => {
    const found = await command<ItemQueryReport>("zotlit:query", {
      search: '"carries the argument of a paper"',
      fields: "attachments[].indexedKey",
    });
    expect(found.rows!.map(({ indexedKey }) => indexedKey)).toEqual([
      PAPER.key,
    ]);

    const outline = await readPdf({ key: PAPER.key, outline: "all" });
    expect(outline.diagnostic?.code).toBe("no-outline");

    const seen: PdfReadAnswer["pages"][number][] = [];
    let next: Record<string, string> | null = { key: PDF.key };
    while (next !== null) {
      const answer = await readPdf(next);
      seen.push(...answer.pages);
      next =
        answer.continue === null
          ? null
          : (Object.fromEntries(
              answer.continue.split(" ").map((part) => part.split("=")),
            ) as Record<string, string>);
    }
    expect(seen.map(({ pdfPage }) => pdfPage)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const page = seen.find(({ text }) => text.includes(LAST_PAGE_WORD.word));
    expect(page).toMatchObject({
      pdfPage: LAST_PAGE_WORD.page,
      pageLabel: "7",
    });

    const { annotation, page: annotated, words } = ON_SECOND_PAGE;
    const around = await readPdf({ key: annotation.key });
    expect(around.annotation?.indexedKey).toBe(annotation.key);
    expect(around.pages.map(({ pdfPage }) => pdfPage)).toEqual([annotated]);
    expect(around.pages[0]!.text).toContain(words);
  }, 120_000);

  it("leads from the outline of a PDF to the text of one section", async () => {
    await using cleanup = new AsyncDisposableStack();
    const path = join(e2eFixture.linkedFilesDir, OUTLINED_PDF.path!);
    cleanup.defer(() => rm(path, { force: true }));
    await copyFile(
      join(e2eVaultPath, "attachments/pdf-reader/chrome.pdf"),
      path,
    );
    await reloadWindow(run.vaultId);

    const { key } = OUTLINED_PDF;
    const { outline } = await readPdf({ key, outline: "all" });
    expect(outline).toEqual([
      { level: 1, title: "Introduction", pdfPage: 1, pageLabel: "i" },
      { level: 1, title: "Methods", pdfPage: 2, pageLabel: "1" },
      { level: 2, title: "Sampling", pdfPage: 3, pageLabel: "2" },
      { level: 1, title: "Project site", pdfPage: null, pageLabel: null },
    ]);
    const { pageLabel } = outline!.find(({ title }) => title === "Sampling")!;
    const section = await readPdf({ key, pages: pageLabel! });
    expect(section.pages).toMatchObject([{ pdfPage: 3, pageLabel }]);
    expect(section.pages[0]!.text).toContain(
      "Page three holds the sampling notes.",
    );
  }, 180_000);
});
