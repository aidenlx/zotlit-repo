import { ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    knownReaders?: ReadonlySet<object>;
  }
}

export const CITED = {
  ...ITEMS.find(({ citationKey }) => citationKey === "tufte1983")!,
  search: "quantitative information",
};

/** Three items of the library hold the PDF that cites the book, and count as one paper. */
export const CITING = {
  count: 1,
  paper: ITEMS.find(({ key }) => key === "RUGIER24")!,
  copy: ITEMS.find(({ key }) => key === "CNPF226A")!,
  pdf: ATTACHMENTS.find(({ key }) => key === "RGRPDF24")!,
  sentence: {
    page: 2,
    text: "However, as explained by Edward Tufte [1], color can be either your greatest ally or your worst enemy if not used properly.",
  },
};

/** Notes the open readers, so that the next one is the one that the step opens, and closes that one at the end. */
export async function newReader(cleanup: AsyncDisposableStack): Promise<void> {
  await obRun(run.vaultId, ({ page }) => {
    page.scratch.knownReaders = new Set(page.reader.views());
  });
  cleanup.defer(() =>
    obRun(run.vaultId, ({ page }) => {
      const known = page.scratch.knownReaders;
      for (const view of page.reader.views())
        if (!known?.has(view)) view.leaf.detach();
      delete page.scratch.knownReaders;
    }),
  );
}

/** Waits for that reader, and gives its attachment, its page and its selected annotations. */
export const landedAt = (
  annotationKey: string | null,
  pageNumber: number | null = 1,
) =>
  obRun(
    run.vaultId,
    async ({ zotlit, page }, { annotationKey, pageNumber }) => {
      await using cleanup = new AsyncDisposableStack();
      const links = page.annotationLinkTools(() => zotlit.services);
      links.restoreLedger(cleanup);
      const known = page.scratch.knownReaders;
      const view = await page.until("the Reader's new tab", () =>
        page.reader.views().find((candidate) => !known?.has(candidate)),
      );
      const {
        page: at,
        selected,
        attachment,
      } = await links.landedIn(view.leaf, annotationKey, pageNumber);
      return { page: at, selected, attachment };
    },
    { annotationKey, pageNumber },
    { timeoutMs: 60_000 },
  );

/** A line end of a PDF has no space, or divides a word. */
const lettersOf = (text: string) =>
  text.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

export async function untilOnlyMarked(
  words: string,
  kind: "passage" | "term" = "passage",
): Promise<number[]> {
  const { pages } = await obRunUntil(
    run.vaultId,
    ({ page }, kind) => {
      const known = page.scratch.knownReaders;
      const view = page.reader.views().find((each) => !known?.has(each));
      const marked = Array.from(
        view?.containerEl.querySelectorAll<HTMLElement>("[data-page-number]") ??
          [],
        (pageEl) => {
          const boxes = Array.from(
            pageEl.querySelectorAll(`[data-zpr-highlight="${kind}"]`),
            (mark) => mark.getBoundingClientRect(),
          );
          const range = pageEl.ownerDocument.createRange();
          let text = "";
          const texts = pageEl.ownerDocument.createTreeWalker(
            pageEl.querySelector(".textLayer") ?? pageEl,
            NodeFilter.SHOW_TEXT,
          );
          while (boxes.length > 0 && texts.nextNode()) {
            const node = texts.currentNode as Text;
            for (let at = 0; at < node.length; at++) {
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const { x, y, width, height } = range.getBoundingClientRect();
              const isUnderMark = boxes.some(
                (box) =>
                  x + width / 2 > box.left &&
                  x + width / 2 < box.right &&
                  y + height / 2 > box.top &&
                  y + height / 2 < box.bottom,
              );
              if (isUnderMark) text += node.data[at];
            }
          }
          return { number: Number(pageEl.dataset.pageNumber), text };
        },
      ).filter(({ text }) => text !== "");
      return {
        text: marked.map(({ text }) => text).join(""),
        pages: marked.map(({ number }) => number),
      };
    },
    kind,
    {
      ready: ({ text }) => lettersOf(text) === lettersOf(words),
      what: `the words "${words}" highlighted in the PDF`,
    },
  );
  return pages;
}
