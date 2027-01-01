import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { format } from "oxfmt";

import config from "@zotlit/config/oxfmt";
import { regex } from "@zotlit/config/regex";

const pandocLocatorOrder =
  "book chapter column figure folio issue line note opus page number-of-pages paragraph part section sub-verbo verse volume".split(
    " ",
  );
const labels = pandocLocatorOrder.filter(
  (name) => name !== "page" && name !== "number-of-pages",
);
const primaryDialects = new Set(
  "af-ZA ar bg-BG ca-AD cs-CZ cy-GB da-DK de-DE el-GR en-US es-ES et-EE eu fa-IR fi-FI fr-FR he-IL hr-HR hu-HU id-ID is-IS it-IT ja-JP km-KH ko-KR la lt-LT lv-LV mn-MN nb-NO nl-NL nn-NO pl-PL pt-PT ro-RO ru-RU sk-SK sl-SI sr-RS sv-SE th-TH tr-TR uk-UA vi-VN zh-CN".split(
    " ",
  ),
);

function locatorRow(tag: string, xml: string) {
  const terms = new Map(
    pandocLocatorOrder.map((label) => [label, new Set<string>()]),
  );
  const term = regex('<term name="([^"]+)"[^/>]*>(.*?)</term>', "gs");
  for (let match; (match = term.exec(xml));) {
    const words = terms.get(match[1]);
    if (!words) continue;
    for (const part of match[2].split(/<[^>]+>/)) {
      const word = part.trim().replaceAll("&#160;", "\u00a0");
      if (word) words.add(word);
    }
  }
  const taken = new Set<string>();
  const row: string[] = [];
  for (const [label, words] of terms) {
    if (labels.includes(label)) {
      const first = [...words].find((word) => !taken.has(word.toLowerCase()));
      if (!first)
        throw new Error(
          `Check the Pandoc terms for ${tag}. No unambiguous ${label}.`,
        );
      row.push(first);
    }
    for (const word of words) taken.add(word.toLowerCase());
  }
  return row.join("|");
}

const wasm = await readFile(
  new URL(import.meta.resolve("@zotlit/pandoc/pandoc.wasm")),
  "utf8",
);
const locale = regex(
  '<locale xmlns=[^>]*xml:lang="([^"]+)"[^>]*>(.*?)</locale>',
  "gs",
);
const rows = new Map<string, string>();
for (let match; (match = locale.exec(wasm));) {
  const [, tag, xml] = match;
  if (tag.split("-").length > 2) continue;
  const key = primaryDialects.has(tag) ? tag.split("-")[0]! : tag.toLowerCase();
  rows.set(key, locatorRow(tag, xml.replaceAll(/<!--.*?-->/gs, "")));
}
if (!rows.has("en")) throw new Error("Check the locale XML in @zotlit/pandoc.");
const distinct = [...rows].filter(
  ([tag, row]) => !tag.includes("-") || rows.get(tag.split("-")[0]!) !== row,
);
const path = fileURLToPath(
  new URL("../src/worker/filter/locator-terms.ts", import.meta.url),
);
const { code, errors } = await format(
  path,
  `const labels = ${JSON.stringify(labels.join(" "))}.split(" ");
const rows = ${JSON.stringify(Object.fromEntries(distinct.sort(([a], [b]) => a.localeCompare(b, "en"))), null, 2)};

export const LOCATOR_TERMS: Readonly<Record<string, Readonly<Record<string, string>>>> =
  Object.fromEntries(Object.entries(rows).map(([locale, row]) => [
    locale, Object.fromEntries(row.split("|").map((term, i) => [labels[i]!, term]))
  ]));`,
  config,
);
if (errors.length > 0) throw new Error(JSON.stringify(errors));
await writeFile(path, code);
console.log(
  `Wrote ${labels.length} locator terms for ${rows.size} locales to ${path}`,
);
