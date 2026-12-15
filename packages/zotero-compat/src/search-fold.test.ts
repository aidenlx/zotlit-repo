import { describe, expect, it } from "vitest";

import { searchFold } from "@zotlit/shared/search-fold";

interface Internal {
  normalizeForSearch(text: string): string;
}

const Zotero: { Utilities: { Internal?: Internal } } = { Utilities: {} };
Object.assign(globalThis, { Zotero });
// The vendored client script assigns its members to the global Zotero.
await import(
  new URL("../zotero-client/normalize-for-search.js", import.meta.url).href
);
const normalizeForSearch = (text: string): string =>
  Zotero.Utilities.Internal?.normalizeForSearch(text) ?? "";

interface Difference {
  readonly name: string;
  readonly reason: string;
  /** Removes the difference from a folded text; the same step on both folds makes them equal. */
  readonly step: (folded: string) => string;
}

/** Each way in which searchFold differs from normalizeForSearch of Zotero. */
const DIFFERENCES: readonly Difference[] = [
  {
    name: "ħ",
    reason:
      "Obsidian folds ħ to h and Zotero keeps it; the Search Tokenizer (zot_fold) and searchFold follow Obsidian, so lodz-like searches for Maltese names find them",
    step: (folded) => folded.replaceAll("ħ", "h"),
  },
  {
    name: "typographic quotes and dashes",
    reason:
      "Zotero folds ‘ ’ ‚ ‛ ′ to ', “ ” „ ‟ ″ to \" and the dashes ‐ ‑ ‒ – — ― − to -; the Search Tokenizer ends a word at each of them, so the full-text search never compares them, and zot_fold and searchFold keep them",
    step: (folded) =>
      folded
        .replaceAll(/[‘’‚‛′]/gu, "'")
        .replaceAll(/[“”„‟″]/gu, '"')
        .replaceAll(/[‐‑‒–—―−]/gu, "-"),
  },
  {
    name: "formatting tags",
    reason:
      "Zotero removes the rich-text tags of a field (<i>, <b>, <sub>, <sup>, the small-caps and nocase <span>) before it folds; the Search Tokenizer ends a word at < and >, and a caller of searchFold compares the text that it shows",
    step: (folded) =>
      folded.replaceAll(
        /<\/?(?:i|b|sub|sup)>|<span (?:style="font-variant:small-caps;"|class="nocase")>|<\/span>/gu,
        "",
      ),
  },
];

function explanation(text: string): string | null {
  let ours = searchFold(text);
  let zotero = normalizeForSearch(text);
  if (ours === zotero) return null;
  for (const { name, step } of DIFFERENCES) {
    ours = step(ours);
    zotero = step(zotero);
    if (ours === zotero) return name;
  }
  return `no row of DIFFERENCES: searchFold gives ${JSON.stringify(searchFold(text))}, Zotero gives ${JSON.stringify(normalizeForSearch(text))}`;
}

const UNASSIGNED = /^\p{Cn}$/u;

describe("searchFold and normalizeForSearch of Zotero", () => {
  it("differ only as a row of DIFFERENCES says, for each code point", () => {
    const counts = new Map<string, number>();
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      if (UNASSIGNED.test(character)) continue;
      const name = explanation(character);
      if (name !== null) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({
      ħ: 5,
      "typographic quotes and dashes": 24,
    });
  });

  it.each([
    ["Müller and Łódź", null],
    ["Straße, Sørensen, Œuvre", null],
    ["ｃｏｖｉｄ ﬁnance x²", null],
    ["ガラス ｶﾞﾗｽ 한글", null],
    ["ΣΊΣΥΦΟΣ İstanbul", null],
    ["Ħal Far", "ħ"],
    ["children’s 1990–2000", "typographic quotes and dashes"],
    ["the <i>Drosophila</i> genome", "formatting tags"],
  ])("folds %j: the difference is %j", (text, name) => {
    expect(explanation(text)).toBe(name);
  });
});
