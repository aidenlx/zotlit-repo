import type {
  Blocks,
  Inline,
  MetaValue,
  Pandoc,
} from "#worker/citation-engine/ast.ts";

import { LOCATOR_TERMS } from "@zotlit/pandoc-pack/worker/filter/locator-terms.ts";

import { defaultLocaleOf } from "./csl-style.ts";

function languageTag(value: MetaValue | undefined) {
  if (value?.t === "MetaString") return value.c;
  const first = value?.t === "MetaInlines" ? value.c[0] : undefined;
  return first?.t === "Str" ? first.c : undefined;
}

function locatorTerms(tag: string) {
  const code = tag.toLowerCase().replace(/-[a-z]{4}-/, "-");
  const language = code.split("-")[0]!;
  return LOCATOR_TERMS[code] ?? LOCATOR_TERMS[language] ?? LOCATOR_TERMS.en!;
}

export function citationJson(
  input: Blocks | Pandoc,
  styleXml: string | undefined,
  locale: string | undefined,
): string {
  const meta = "meta" in input ? input.meta : undefined;
  const localized = localizeLocator(styleXml, locale, meta);
  return JSON.stringify(input, (key, value: unknown) =>
    key === "citationSuffix" && Array.isArray(value)
      ? value.map(localized)
      : value,
  );
}

export function localizeLocator(
  styleXml: string | undefined,
  locale: string | undefined,
  meta?: Pandoc["meta"],
) {
  const tag =
    languageTag(meta?.lang) ??
    locale ??
    languageTag(meta?.locale) ??
    (styleXml && defaultLocaleOf(styleXml)) ??
    "en";
  const terms = locatorTerms(tag);
  return (inline: Inline): Inline => {
    if (inline.t !== "Span") return inline;
    const label = inline.c[0][2].find(([key]) => key === "zotlit")?.[1];
    if (!label) return inline;
    const term = terms[label];
    return typeof term === "string" ? { t: "Str", c: term } : inline;
  };
}
