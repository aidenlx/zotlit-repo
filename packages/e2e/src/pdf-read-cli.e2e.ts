import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { e2eFixture, e2eVaultPath } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import type { ItemQueryReport } from "./e2e-run-query-types.ts";
import { cliCommand, obRun, readUntil } from "./obsidian-cli.ts";
import { landedAt, newReader, untilOnlyMarked } from "./reader-landing.ts";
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
    readonly quality: string;
    readonly blocks: readonly {
      readonly text: string;
      readonly link: string;
    }[];
  }[];
  readonly outlineSource?: string;
  readonly outline?: readonly {
    readonly level: number;
    readonly title: string;
    readonly pdfPage: number | null;
    readonly pageLabel: string | null;
  }[];
  readonly attachment: { readonly url: string | null };
  readonly annotation?: { readonly indexedKey: string };
  readonly diagnostic?: { readonly code: string };
}

interface PageMatch {
  readonly key: string;
  readonly pdfPage: number;
  readonly link: string;
}

const command = async <T>(name: string, args: Record<string, string>) =>
  JSON.parse(await cliCommand(run.vaultId, name, { args })) as T;

const readPdf = (args: Record<string, string>) =>
  readUntil(
    () => command<PdfReadAnswer>("zotlit:read", args),
    ({ diagnostic }) => diagnostic?.code !== "still-reading",
    { what: "the text of the PDF", tries: 120 },
  );

const textOf = ({ blocks }: PdfReadAnswer["pages"][number]) =>
  blocks.map(({ text }) => text).join("\n");

const QUOTE_NOTE = "quote-of-a-paper.md";

async function clickInNote(
  cleanup: AsyncDisposableStack,
  url: string,
): Promise<void> {
  cleanup.defer(() =>
    obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const note = app.vault.getFileByPath(path);
        if (note) await app.vault.delete(note);
      },
      { path: QUOTE_NOTE },
    ),
  );
  await obRun(
    run.vaultId,
    async ({ zotlit, page }, { url, path }) => {
      const links = page.annotationLinkTools(() => zotlit.services);
      // The PDF opens in the tab of the note, so this step closes nothing.
      const { view } = await links.showNote(new AsyncDisposableStack(), {
        notePath: path,
        content: `[p. 7](${url})`,
        gesture: "reading",
      });
      const { link } = await links.linkTarget(view, {
        url,
        gesture: "reading",
        linkText: "p. 7",
      });
      link.click();
    },
    { url, path: QUOTE_NOTE },
    { timeoutMs: 60_000 },
  );
}

describe("the text of a PDF on the command line", () => {
  registerEndToEndRunHooks();

  it("leads from a search to the page of the paper that has the answer, and from the quote back to the PDF", async () => {
    await using cleanup = new AsyncDisposableStack();
    const found = await command<ItemQueryReport>("zotlit:query", {
      search: '"carries the argument of a paper"',
      fields: "attachments[].indexedKey",
    });
    expect(found.rows!.map(({ indexedKey }) => indexedKey)).toEqual([
      PAPER.key,
    ]);

    const outline = await readPdf({ key: PAPER.key, outline: "all" });
    expect(outline.outlineSource).toBe("generated");
    expect(outline.outline?.length).toBeGreaterThan(0);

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
    const page = seen.find((each) =>
      textOf(each).includes(LAST_PAGE_WORD.word),
    )!;
    expect(page).toMatchObject({
      pdfPage: LAST_PAGE_WORD.page,
      pageLabel: "7",
      quality: "read",
    });

    const { link } = page.blocks.find(({ text }) =>
      text.includes(LAST_PAGE_WORD.word),
    )!;
    await newReader(cleanup);
    await clickInNote(cleanup, `${outline.attachment.url}${link}`);
    expect(await landedAt(null, LAST_PAGE_WORD.page)).toMatchObject({
      page: LAST_PAGE_WORD.page,
    });
    const start = new URLSearchParams(link.slice(1)).get("exact")!;
    expect(await untilOnlyMarked(start, "term")).toEqual([LAST_PAGE_WORD.page]);

    const { annotation, page: annotated, words } = ON_SECOND_PAGE;
    const around = await readPdf({ key: annotation.key });
    expect(around.annotation?.indexedKey).toBe(annotation.key);
    expect(around.pages.map(({ pdfPage }) => pdfPage)).toEqual([annotated]);
    expect(textOf(around.pages[0]!)).toContain(words);
  }, 120_000);

  it("leads from words that only a PDF has to the page and the passage", async () => {
    await using cleanup = new AsyncDisposableStack();
    const search = { search: LAST_PAGE_WORD.word, fields: "matches" };
    const found = await readUntil(
      () =>
        command<ItemQueryReport>("zotlit:query", {
          ...search,
          "search-in": "page",
        }),
      ({ rows, warnings }) =>
        warnings?.length === 0 &&
        rows!.some(({ indexedKey }) => indexedKey === PAPER.key),
      { what: "the text of the PDF in the search", tries: 120 },
    );
    const { matches } = found.rows!.find(
      ({ indexedKey }) => indexedKey === PAPER.key,
    )!.values as { matches: readonly PageMatch[] };
    expect(matches).toMatchObject([
      { kind: "page", key: PDF.key, pdfPage: 7, pageLabel: "7" },
    ]);

    const recordOnly = await command<ItemQueryReport>("zotlit:query", search);
    expect(recordOnly.rows!.map(({ indexedKey }) => indexedKey)).not.toContain(
      PAPER.key,
    );

    const [{ key, pdfPage, link }] = matches as [PageMatch];
    const { attachment } = await readPdf({ key, "pdf-pages": `${pdfPage}` });
    await newReader(cleanup);
    await clickInNote(cleanup, `${attachment.url}${link}`);
    expect(await landedAt(null, pdfPage)).toMatchObject({ page: pdfPage });
    const passage = new URLSearchParams(link.slice(1)).get("exact")!;
    expect(passage).toContain(LAST_PAGE_WORD.word);
    expect(await untilOnlyMarked(passage, "term")).toEqual([pdfPage]);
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
    const { outline, outlineSource } = await readPdf({ key, outline: "all" });
    expect(outlineSource).toBe("native");
    expect(outline).toEqual([
      { level: 1, title: "Introduction", pdfPage: 1, pageLabel: "i" },
      { level: 1, title: "Methods", pdfPage: 2, pageLabel: "1" },
      { level: 2, title: "Sampling", pdfPage: 3, pageLabel: "2" },
      { level: 1, title: "Project site", pdfPage: null, pageLabel: null },
    ]);
    const { pageLabel } = outline!.find(({ title }) => title === "Sampling")!;
    const section = await readPdf({ key, pages: pageLabel! });
    expect(section.pages).toMatchObject([{ pdfPage: 3, pageLabel }]);
    expect(textOf(section.pages[0]!)).toContain(
      "Page three holds the sampling notes.",
    );
  }, 180_000);
});
