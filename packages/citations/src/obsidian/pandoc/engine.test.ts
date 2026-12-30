import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import type { CslItemData } from "@zotlit/db";
import { pandocRelease } from "@zotlit/pandoc-pack/pandoc-release.ts";

import type { ExportEngine, PrepareRequest, RenderRequest } from "./engine.ts";
import { createExportEngine } from "./engine.ts";

const WASM_PATH = join(await pandocRelease(), "pandoc.wasm");

const TIMEOUT = 60_000;

const ZETA: CslItemData = {
  id: "1/ZETA1234",
  type: "book",
  title: "A study of nothing",
  author: [{ family: "Zeta", given: "Ann" }],
  issued: { "date-parts": [[2020]] },
};
const RESOLVE_FILTER = `
local citations = nil

function Link(link)
  if citations == nil then
    local file = io.open("resolve-map.json", "r")
    citations = pandoc.json.decode(file:read("a")).citations
    file:close()
  end
  local linkpath = link.target:gsub("%%(%x%x)", function(hex)
    return string.char(tonumber(hex, 16))
  end)
  local key = citations[linkpath]
  if key == nil then return nil end
  return pandoc.Cite(
    { pandoc.Str("[@" .. key .. "]") },
    { pandoc.Citation(key, "NormalCitation") }
  )
end
`;

const LOCALE_STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>Localized</title>
    <id>http://example.com/localized</id>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
  <citation><layout><text variable="citation-number"/></layout></citation>
  <bibliography><layout><text term="editor" form="long"/></layout></bibliography>
</style>`;

const RESOLVE_MAP = JSON.stringify({ citations: { "Zeta 2020": ZETA.id } });
const DOCUMENT = "Cited here [[Zeta 2020]].\n\n# References\n";

describe("createExportEngine", { timeout: TIMEOUT }, () => {
  let engine: ExportEngine;

  beforeAll(async () => {
    engine = await createExportEngine(new Blob([await readFile(WASM_PATH)]));
    return () => engine[Symbol.asyncDispose]();
  });

  async function renderDocument({
    markdown,
    luaFilters,
    files,
    ...render
  }: Omit<RenderRequest, "document"> & PrepareRequest) {
    const document = await engine.prepareDocument({
      markdown,
      luaFilters,
      files,
    });
    return await engine.renderPrepared({ ...render, document });
  }

  async function citedHtml({
    markdown = DOCUMENT,
    locale,
  }: {
    markdown?: string;
    locale?: string;
  }): Promise<string> {
    const html = await renderDocument({
      markdown,
      format: "html",
      bibliography: [ZETA],
      styleXml: LOCALE_STYLE,
      locale,
      luaFilters: [RESOLVE_FILTER],
      files: { "resolve-map.json": RESOLVE_MAP },
    });
    return new TextDecoder().decode(html);
  }

  it("reports every citation the document makes, body before metadata", async () => {
    const document = await engine.prepareDocument({
      markdown:
        '---\nnocite: "[@uncited2019]"\n---\n\nCited [@zeta2020] and [@adams2018].\n',
    });

    expect(document.citedIds).toEqual(["zeta2020", "adams2018", "uncited2019"]);
  });

  it("leaves text Pandoc reads as no citation out", async () => {
    const document = await engine.prepareDocument({
      markdown:
        "Code `@zeta2020`, escaped \\@adams2018, and an email a@b.com.\n",
    });

    expect(document.citedIds).toEqual([]);
  });

  it("rewrites the ids a prepared document spells", async () => {
    const document = await engine.prepareDocument({
      markdown: "Cited [@zeta2020; @adams2018].\n",
    });

    const renamed = document.withCitedIds(new Map([["zeta2020", ZETA.id]]));
    expect(renamed.citedIds).toEqual([ZETA.id, "adams2018"]);
    expect(document.citedIds).toEqual(["zeta2020", "adams2018"]);
  });

  it("converts a document with a resolve map into docx bytes", async () => {
    const docx = await renderDocument({
      markdown: DOCUMENT,
      format: "docx",
      bibliography: [ZETA],
      luaFilters: [RESOLVE_FILTER],
      files: { "resolve-map.json": RESOLVE_MAP },
    });

    expect(docx.slice(0, 4)).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
  });

  it("converts a document in the Citation Locale a request names", async () => {
    const html = await citedHtml({ locale: "de-DE" });

    expect(html).toContain("Herausgeber");
    expect(/<html[^>]*lang=/.test(html)).toBe(false);
  });

  it("leaves a document that declares its own language in it", async () => {
    const html = await citedHtml({
      markdown: `---\nlang: fr\n---\n\n${DOCUMENT}`,
      locale: "de-DE",
    });

    expect(html).toContain('lang="fr"');
    expect(html).toContain("éditeur");
  });

  it("reads a document's own metadata as the document's, marker name and all", async () => {
    const html = await citedHtml({
      markdown: `---\nlang: fr\nzotlit-citation-locale: true\n---\n\n${DOCUMENT}`,
      locale: "de-DE",
    });

    expect(html).toContain('lang="fr"');
    expect(html).toContain("éditeur");
  });

  it("serializes concurrent requests without crossing their virtual files", async () => {
    const resolved = async (key: string) => {
      const document = await engine.prepareDocument({
        markdown: DOCUMENT,
        luaFilters: [RESOLVE_FILTER],
        files: {
          "resolve-map.json": JSON.stringify({
            citations: { "Zeta 2020": key },
          }),
        },
      });
      return document.citedIds;
    };

    await expect(
      Promise.all([resolved("first"), resolved("second")]),
    ).resolves.toEqual([["first"], ["second"]]);
  });
});
