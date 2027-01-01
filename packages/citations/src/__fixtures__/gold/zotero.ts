import { decodeHTML } from "entities/decode";
import { compileFunction } from "node:vm";

import type { GoldCase } from "./cases.ts";
import type { Upstream } from "./upstream.ts";

import { defaultLocaleOf } from "#core/pandoc/csl-style.ts";

const articleTypes = new Set([
  "article-journal",
  "article-magazine",
  "article-newspaper",
]);

interface Citeproc {
  debug: () => void;
  error: (message: string) => never;
  Engine: new (
    system: object,
    xml: string,
    locale: string,
    override: boolean,
  ) => {
    opt: {
      class: string;
      development_extensions: {
        wrap_url_and_doi: boolean;
        parse_names: boolean;
      };
    };
    setOutputFormat(format: string): void;
    updateItems(ids: string[]): void;
    makeBibliography(): false | [{ entry_ids: string[][] }, string[]];
    rebuildProcessorState(
      citations: object[],
      format: string,
      uncited: string[],
    ): [string, number, string][];
  };
}

// Zotero style.js:952–967 leaves styles that already use event-title alone.
function zoteroStyle(xml: string) {
  if (/variable="[^"]*event-title/.test(xml)) return xml;
  return xml.replaceAll(/variable="[^"]*"/g, (attr) =>
    attr.replace(/event(?= |")/, "event-title"),
  );
}

function fromHtml(html: string) {
  return decodeHTML(html.replaceAll(/<[^>]*>/g, ""));
}

export function openZotero({ citeproc, locales }: Upstream) {
  const load = compileFunction(`${citeproc}\nreturn CSL`) as () => Citeproc;
  const CSL = load();
  CSL.debug = () => {};
  CSL.error = (message) => {
    throw new Error(message);
  };

  function resolveLocale(name: string) {
    if (locales.has(name)) return name;
    const language = name.split("-")[0]!;
    return (
      locales.keys().find((tag) => tag.startsWith(`${language}-`)) ?? "en-US"
    );
  }

  return (example: GoldCase, xml: string) => {
    const { items, target, style, locale, citations } = example;
    const byId = new Map(items.map((item) => [item.id, item]));
    const system = {
      retrieveItem: (id: string) => {
        const item = structuredClone(byId.get(String(id))!);
        // Zotero cite.js:672 follows export.citePaperJournalArticleURL, off by default.
        if (articleTypes.has(item.type) && Boolean(item.page)) {
          delete item.URL;
          delete item.accessed;
        }
        item.system_id = String(id);
        return item;
      },
      retrieveLocale: (name: string) => locales.get(resolveLocale(name)),
      // Zotero style.js:849 and cite.js:628 select subtitle capitalization by style ID.
      uppercase_subtitles:
        /^(?:apa|academy-of-management)(?:$|-)|^freshwater-science/.test(style),
    };
    const engine = new CSL.Engine(
      system,
      zoteroStyle(xml.trimStart()),
      resolveLocale(locale ?? defaultLocaleOf(xml) ?? "en-US"),
      true,
    );
    engine.setOutputFormat("html");
    engine.opt.development_extensions.wrap_url_and_doi = true;
    engine.opt.development_extensions.parse_names = false;

    const lines: string[] = [];
    if (target.kind === "entry") {
      engine.updateItems([...byId.keys()]);
    } else {
      const clusters = citations.map(({ zotero }, index) => ({
        citationID: `c${index}`,
        citationItems: structuredClone(zotero.items),
        properties: {
          noteIndex: engine.opt.class === "note" ? index + 1 : 0,
          ...(zotero.composite && { mode: "composite" }),
        },
      }));
      const rendered = engine.rebuildProcessorState(clusters, "html", []);
      if (target.kind === "citation")
        return [fromHtml(rendered[target.index]![2])];
      for (const [, , html] of rendered) lines.push(fromHtml(html));
    }
    const bibliography = engine.makeBibliography();
    if (bibliography === false) throw new Error("No bibliography");
    const [metadata, entries] = bibliography;
    const texts = entries.map((html) =>
      fromHtml(html.replace(/<div class="csl-left-margin">.*?<\/div>/s, "")),
    );
    if (target.kind === "entry") {
      const index = metadata.entry_ids.findIndex((ids) =>
        ids.includes(target.id),
      );
      if (index < 0) throw new Error(`No bibliography entry for ${target.id}`);
      return [texts[index]!];
    }
    return [...lines, ...texts];
  };
}
