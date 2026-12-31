import type { ReaderLayer } from "#/obsidian/layer.ts";
import { resolve } from "node:path";
import type { App } from "obsidian";
import { TExternalFile, TFile } from "obsidian";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ShownPdf } from "@zotlit/reader-api";

import type { HostReport } from "./__fixtures__/host.browser.ts";

import { obsidianHost } from "#/obsidian/host.ts";
import { TEST_PLATFORM } from "#test/data.ts";
import {
  binaryAssets,
  obsidianSetup,
  obsidianStandIn,
  readerAlias,
} from "#test/vite.ts";

function hostOf(pdf: ShownPdf, address: string | null = null) {
  const generateMarkdownLink = (
    ...[file, , subpath, alias]: Parameters<
      App["fileManager"]["generateMarkdownLink"]
    >
  ) => `[[${file.path}${subpath}|${alias}]]`;
  const app = stubService<App>("App", {
    fileManager: stubService<App["fileManager"]>("FileManager", {
      generateMarkdownLink,
    }),
  });
  const layer = Object.assign(
    {} satisfies Partial<ReaderLayer> as ReaderLayer,
    {
      app,
      platform: TEST_PLATFORM,
      addressOf: () => address,
    },
  );
  const element = {} satisfies Partial<HTMLElement> as HTMLElement;
  return obsidianHost(layer, { pdf, sourcePath: null, element });
}

const ADDRESS = "zotero://open-pdf/library/items/ABCD2345?page=2&exact=river";

it("links a PDF of the vault by its file, and a PDF outside the vault only by the address that a plugin gives", () => {
  const inVault = Object.assign(new TFile(), { path: "a.pdf" });
  const outside = Object.assign(new TExternalFile(), { path: "file:/z/a.pdf" });
  const source = { key: "ABCD2345", name: "a.pdf", owner: null };

  const vault = hostOf({ file: inVault }, ADDRESS);
  expect(vault.link("#page=2", "a, page 2")).toBe("[[a.pdf#page=2|a, page 2]]");
  expect(vault.linksPosition).toBe(true);
  for (const pdf of [{ file: outside }, { source }]) {
    const host = hostOf(pdf, ADDRESS);
    expect(host.link("#page=2&exact=river", "a, page 2")).toBe(
      `[a, page 2](${ADDRESS})`,
    );
    expect(host.linksPosition).toBe(false);
    expect(hostOf(pdf).link("#page=2", "a, page 2")).toBeNull();
  }
});

it("finds words in a text as the other searches of ZotLit do", async () => {
  const find = await hostOf({ file: new TFile() }).findWords();
  expect(find("Café and Łódź", "cafe")).toEqual([[0, 4]]);
  expect(find("Café and Łódź", "lodz")).toEqual([[9, 13]]);
  expect(find("Methods", "results")).toEqual([]);
});

it("tells what covers the lower edge of a phone, a tablet and a desktop, and holds one step of Back on a phone", async () => {
  const entry = resolve(import.meta.dirname, "__fixtures__/host.browser.ts");
  const report = (await runInElectron({
    entry,
    name: "pdfReaderHostTrial",
    marker: "PDF_READER_HOST_RESULT",
    plugins: [binaryAssets, obsidianSetup(entry)],
    alias: { ...readerAlias, ...obsidianStandIn },
    timeoutMs: 60_000,
  })) as HostReport;
  onTestFailed(() => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  });
  const typing = { covered: 336, keyboard: 336 };
  expect(report).toEqual({
    phone: {
      platform: { phone: true, touchScreen: true },
      atRest: { covered: 64, keyboard: 0 },
      typing,
      heard: [typing],
      boxesLeft: 0,
    },
    tablet: { atRest: { covered: 25, keyboard: 0 }, typing },
    desktop: {
      platform: { phone: false, touchScreen: false },
      statusBar: { covered: 26, keyboard: 0 },
      heard: [{ covered: 0, keyboard: 0 }],
      backs: 0,
    },
    listButton: { afterTheArrows: true, withoutArrows: true },
    pageKeys: { paper: ["next-page"], list: [], field: [] },
    back: { scopes: 0, presses: 2, pressesAfterRelease: 0 },
  });
}, 90_000);
