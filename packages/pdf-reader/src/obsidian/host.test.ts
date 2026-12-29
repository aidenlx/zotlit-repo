import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { App } from "obsidian";
import { TExternalFile, TFile } from "obsidian";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ShownPdf } from "@zotlit/reader-api";

import { obsidianHost } from "#/obsidian/host.ts";
import { TEST_PLATFORM } from "#test/data.ts";

vi.mock("obsidian", () => import("#test/obsidian.ts"));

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
