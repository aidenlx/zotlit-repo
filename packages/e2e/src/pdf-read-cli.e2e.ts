import { describe, expect, it } from "vitest";

import { ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand, readUntil } from "./obsidian-cli.ts";

const PAPER = ITEMS.find(({ key }) => key === "RUGIER24")!;
const PDF = ATTACHMENTS.find(({ key }) => key === "RGRPDF24")!;

/** The paper says this on its last page, and nowhere in its Zotero record. */
const LAST_PAGE_WORD = { page: 7, word: "networks" };

interface PdfReadAnswer {
  readonly ok: boolean;
  readonly continue: string | null;
  readonly pages: readonly {
    readonly pdfPage: number;
    readonly pageLabel: string | null;
    readonly text: string;
  }[];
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
  }, 120_000);
});
