import type { Language } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { describe, expect, it } from "vitest";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { etaLanguage } from "./eta-language.ts";
import { templateHighlighters } from "./highlight.ts";
import { liquidTemplate, refusedLiquidMarks } from "./liquid.ts";

/** The source text under each public class: the colors of the tree, and the marks for the tags that the Liquid parser refuses. */
function hooked(source: string, language: Language) {
  const tree = language.parser.parse(source);
  const spans: { from: number; to: number; classes: string }[] = [];
  highlightTree(tree, templateHighlighters, (from, to, classes) =>
    spans.push({ from, to, classes }),
  );
  if (language === liquidTemplate.language)
    for (const { from, to, value } of refusedLiquidMarks(source, tree)) {
      const { class: classes } = value.spec as { class: string };
      spans.push({ from, to, classes });
    }
  spans.sort((a, b) => a.from - b.from);
  return (hook: string) =>
    spans
      .filter(({ classes }) => classes.split(" ").includes(hook))
      .map(({ from, to }) => source.slice(from, to));
}

describe("template token hooks", () => {
  it("names each kind of Liquid token by its public class", () => {
    const texts = hooked(
      '{%- if zt.notes.size > 0 -%}{{ zt.title | map: "x", 2 }}{% endif %}',
      liquidTemplate.language,
    );
    expect(texts(themeHook.templateDelimiter)).toEqual([
      "{%-",
      "-%}",
      "{{",
      "}}",
      "{%",
      "%}",
    ]);
    expect(texts(themeHook.templateKeyword)).toEqual(["if", "endif"]);
    expect(texts(themeHook.templateVariable)).toEqual(["zt", "zt"]);
    expect(texts(themeHook.templateProperty)).toEqual([
      "notes",
      "size",
      "title",
    ]);
    expect(texts(themeHook.templateFilter)).toEqual(["map"]);
    expect(texts(themeHook.templateString)).toEqual(['"x"']);
    expect(texts(themeHook.templateValue)).toEqual(["0", "2"]);
    expect(texts(themeHook.templateOperator)).toEqual([".", ".", ">", "."]);
    expect(texts(themeHook.templatePunctuation)).toEqual(["|", ":", ","]);
  });

  it("colors a ZotLit block tag and its closer, which the parser refuses", () => {
    const texts = hooked("{% bq %}x{%- endbq -%}", liquidTemplate.language);
    expect(texts(themeHook.templateDelimiter)).toEqual([
      "{%",
      "%}",
      "{%-",
      "-%}",
    ]);
    expect(texts(themeHook.templateKeyword)).toEqual(["bq", "endbq"]);
  });

  it("names Eta delimiters and keeps tag bodies plain", () => {
    const texts = hooked("<%= it.title.toUpperCase() %>", etaLanguage);
    expect(texts(themeHook.templateDelimiter)).toEqual(["<%=", "%>"]);
    expect(texts(themeHook.templateVariable)).toEqual([]);
    expect(texts(themeHook.templateProperty)).toEqual([]);
    expect(texts(themeHook.templateFilter)).toEqual([]);
  });
});
