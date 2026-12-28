import { resolve } from "node:path";
import { expect, it, onTestFailed } from "vitest";

import { regex } from "@zotlit/config/regex";
import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { MenusReport } from "./menus.browser-test.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

const SELECTION_LINK = regex("&selection=(?<at>\\d+),4,\\k<at>,15\\|");
const CHOSEN =
  "exact=fox+and+the&prefix=af%C3%A9+r%C3%A9sum%C3%A9+na%C3%AFve+Cafe+resume+naive+The+&suffix=+Fox.+foxes+are+not+a+fox+Visit+the+proje";
const MARKED =
  "exact=The+highlighted+sentence+on+page+two.&prefix=hods+Sampling+starts+on+the+next+page.+";

it.skipIf(!testElectron)(
  "copies text, links, annotations, pages and sections from each menu, then adds the extension items, and works an offered outline as one of the file",
  async () => {
    const result = await runInElectron({
      entry: resolve(import.meta.dirname, "menus.browser-test.ts"),
      name: "pdfReaderMenusTrial",
      marker: "PDF_READER_MENUS_RESULT",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 120_000,
    });
    const report = JSON.parse(
      JSON.stringify(result).replaceAll(/&at=0\.\d+/gu, ""),
    ) as MenusReport;
    onTestFailed(() => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    });
    const link = (subpath: string, alias: string) =>
      `[[chrome.pdf${subpath}|chrome, ${alias}]]`;
    const selection = report.text.copied["copy-selection-link"] ?? "";
    const at = SELECTION_LINK.exec(selection)?.groups.at;
    expect(at).toBeDefined();
    const selectionSubpath = `#page=1&${CHOSEN}&selection=${at},4,${at},15`;
    expect(report.text).toEqual({
      ids: ["copy", "copy-as-quote", "copy-selection-link", "probe-text"],
      copied: {
        copy: "fox and the",
        "copy-as-quote": `> fox and the\n\n${link(selectionSubpath, "page 1")}`,
        "copy-selection-link": `[[chrome.pdf${selectionSubpath}|p.\u00a0i · fox and the]]`,
      },
    });
    expect(report.relanded).toEqual(["passage", "term"]);

    const highlight = link(`#page=2&${MARKED}&annotation=9R`, "page 2");
    expect(report.annotation).toEqual({
      ids: ["copy-annotation", "copy-annotation-link", "probe-pdf-annotation"],
      copied: {
        "copy-annotation": `> The highlighted sentence on page two.\n\n${highlight}`,
        "copy-annotation-link": `[[chrome.pdf#page=2&${MARKED}&annotation=9R|p.\u00a01 · The highlighted sentence on page two.]]`,
      },
    });
    expect(report.link).toEqual({
      ids: ["copy-annotation-link", "probe-pdf-annotation"],
      copied: {
        "copy-annotation-link": link("#page=1&annotation=10R", "page 1"),
      },
    });
    expect(report.page).toEqual({
      ids: ["probe-page"],
      copied: {},
    });
    expect(report.thumbnail).toEqual({
      ids: ["copy-page-link", "probe-thumbnail"],
      copied: { "copy-page-link": link("#page=2", "page 2") },
    });
    expect(report.outline).toEqual({
      ids: ["copy-section-link", "probe-outline"],
      copied: {
        "copy-section-link": link("#page=1&offset=72,720,0", "Introduction"),
      },
    });
    expect(report.methods.copied).toEqual({
      "copy-section-link": link("#page=2&offset=72,700", "Methods"),
    });
    expect(report.targets).toEqual([
      `text:fox and the:${selectionSubpath}`,
      "pdf-annotation:0:10R",
      "page:0",
      "pdf-annotation:1:9R",
      "thumbnail:1",
      "outline:Introduction:#page=1&offset=72,720,0",
      "outline:Methods:#page=2&offset=72,700",
    ]);
    expect(report.popup).toEqual({
      copied: `> The highlighted sentence on page two.\n\n${highlight}\n\nCheck this sentence.`,
      escape: true,
      gone: true,
      stale: false,
      optionClosed: true,
    });
    expect(report.titled).toEqual([
      "[[chrome.pdf#page=1|chrome, 1 Introduction ]]",
      "[[chrome.pdf#page=1|chrome, Results and discussion of the experiment on the reading of PDFs]]",
    ]);
    expect(report.highlights).toEqual(["河流记忆", "강과 물이"]);
    expect(report.copyKey).toEqual({
      page: { text: "河流保存记忆", handled: true },
      caret: { text: "", handled: false },
      findInput: { text: "", handled: false },
    });
    const passage = link(`#page=1&${CHOSEN}&md5=01234567`, "page 1");
    const marked = `#page=2&${MARKED}&md5=01234567`;
    const markedQuote = `> The highlighted sentence on page two.\n\n${link(marked, "page 2")}`;
    expect(report.quoted).toEqual({
      text: {
        ids: ["copy", "copy-as-quote", "copy-selection-link"],
        copied: {
          copy: "fox and the",
          "copy-as-quote": `> fox and the\n\n${passage}`,
          "copy-selection-link": passage.replace(
            "chrome, page 1",
            "p.\u00a0i · fox and the",
          ),
        },
      },
      relanded: "the chosen words",
      copiedBeforeMd5: expect.stringMatching(
        /\[\[chrome\.pdf#page=1&exact=fox\+and\+the\+Fox\.[^&]*The\+highlighted&.*&end-page=2\|chrome, page 1\]\]$/u,
      ) as unknown,
      heldByPdfjs: "PDF-",
      twoPages: expect.stringMatching(
        /\[\[chrome\.pdf#page=1&exact=fox\+and\+the\+Fox\.[^&]*The\+highlighted&.*&end-page=2&md5=01234567\|chrome, page 1\]\]$/u,
      ) as unknown,
      annotation: {
        ids: ["copy-annotation", "copy-annotation-link"],
        copied: {
          "copy-annotation": markedQuote,
          "copy-annotation-link": `[[chrome.pdf${marked}|p.\u00a01 · The highlighted sentence on page two.]]`,
        },
      },
      popup: `${markedQuote}\n\nCheck this sentence.`,
    });
    const atTheLine: unknown = expect.closeTo(0, 0);
    expect(report.offered).toEqual({
      before: true,
      pages: ["1", "4", "6"],
      pageIndex: 3,
      fromTop: atTheLine,
      revealed: [false, false, true],
      link: {
        ids: ["copy-section-link"],
        copied: {
          "copy-section-link":
            "[[navigation.pdf#page=4&offset=0,300|navigation, Methods]]",
        },
      },
      afterReload: 0,
    });
  },
  150_000,
);
