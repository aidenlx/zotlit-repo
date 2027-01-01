import { parseEntities } from "parse-entities";

import { regex } from "@zotlit/config/regex";
import type { CslItemData } from "@zotlit/db";

import { styleFileOf } from "./csl-style.ts";

const SUBTITLE_STYLE =
  /(?:^|\/)(?:(?:apa|academy-of-management)(?:$|-)|freshwater-science)/;

const TITLE_BREAK = regex(
  "([.?!]\\s+|\\s*:+\\s+|\\s*—\\s*|\\s+-\\s+|\\s*-{2,}\\s*)",
);
const FIRST_WORD = /<\/?(?:i|b)>|[^\s\u200b‘’“”"'–—/.,;?!:[\]()<-]+|</gu;

const QUOTE_PAIRS = new Map([
  ["“", { next: "“", close: "”" }],
  ["‘", { next: "‘", close: "’" }],
  [' "', { next: " '", close: '"' }],
  [" '", { next: ' "', close: "'" }],
]);

function unmatchedQuote(part: string, start: number): boolean {
  if (!/["'‘’“”]/.test(part[start - 1] ?? "")) return false;
  const stack: { next: string; close: string; end: number }[] = [];
  for (const match of part.matchAll(/ ?["']|[‘’“”]/g)) {
    const mark = match[0];
    const end = match.index + mark.length;
    const pair = QUOTE_PAIRS.get(mark);
    const top = stack.at(-1);
    if (pair) {
      if (top && top.next !== mark) {
        if (top.end === start) return true;
        stack.pop();
      }
      stack.push({ ...pair, end });
    } else if (top?.close === mark) {
      stack.pop();
    } else if (end === start) return true;
  }
  return stack.some((quote) => quote.end === start);
}

function capitalizeFirst(part: string, locale: string): string {
  for (const match of part.matchAll(FIRST_WORD)) {
    const word = match[0];
    if (word.length > 1 && word.startsWith("<")) continue;
    if (
      unmatchedQuote(part, match.index) ||
      word !== word.toLocaleLowerCase(locale) ||
      /^[\u0370-\u03ff]$/u.test(word)
    )
      break;
    return (
      part.slice(0, match.index) +
      part
        .slice(match.index)
        .replace(/^./u, (letter) => letter.toLocaleUpperCase(locale))
    );
  }
  return part;
}

function titleParts(text: string, shortTitle: unknown): string[] {
  if (typeof shortTitle === "string" && shortTitle.length > 0) {
    const offset = shortTitle.replace(/[?!]+$/, "").length;
    const tail = text.slice(offset);
    const separator = TITLE_BREAK.exec(tail);
    if (separator?.index === 0) {
      const main =
        text.slice(0, offset) + separator[0].replaceAll(/[^?!]/g, "");
      if (
        main
          .trim()
          .localeCompare(shortTitle, "en", { sensitivity: "accent" }) === 0
      ) {
        return [
          main.trim(),
          separator[0].replaceAll(/[?!]/g, ""),
          tail.slice(separator[0].length),
        ];
      }
    }
  }
  const parts = text.split(TITLE_BREAK);
  for (let i = parts.length - 3; i >= 0; i -= 2) {
    const left = parts[i]!.trim();
    const last = left.slice(-1);
    parts[i] = left;
    if (last !== last.toLowerCase()) {
      parts.splice(i, 3, left + parts[i + 1]! + parts[i + 2]!);
    }
  }
  return parts;
}

function capitalizeTitle(
  parts: string[],
  container: boolean,
  { locale, language }: { locale: string; language: string },
): string {
  const singleSubtitle =
    !container && parts.length === 3 && parts[0] !== "" && parts[2] !== "";
  const space = locale.toLowerCase() === "fr" ? "\u202f" : "";
  return parts
    .map((part, index) => {
      if (index % 2 === 0) {
        return index === 0 && singleSubtitle
          ? part
          : capitalizeFirst(part, language);
      }
      if (/[-—]/.test(part)) return "—";
      if (singleSubtitle && part.includes(":")) return `${space}: `;
      const mark = /[:?!] /.exec(part);
      return mark ? space + mark[0] : part;
    })
    .join("")
    .replaceAll(/ (?=[:;?!»])/g, "\u202f")
    .replaceAll("« ", "«\u202f")
    .replaceAll(/\s\s/g, "\u00a0 ");
}

export function prepareItems(
  items: readonly CslItemData[],
  styleXml: string | undefined,
): CslItemData[] {
  const style = styleXml === undefined ? undefined : styleFileOf("", styleXml);
  const locale =
    /^[a-z]{2,3}(?=-|$)/i.exec(style?.defaultLocale ?? "")?.[0] ?? "en";
  const capitalize = style !== undefined && SUBTITLE_STYLE.test(style.id);
  return items.map((item) => {
    const prepared = { ...item };
    const language =
      typeof item.language === "string"
        ? /^[a-z]{2,3}(?![a-z])/i.exec(item.language)?.[0]
        : undefined;
    for (const [field, value] of Object.entries(item)) {
      if (field === "id" || typeof value !== "string") continue;
      if (field === "language") {
        if (/^(?:english|eng)$/i.test(value.trim())) prepared[field] = "en";
        continue;
      }
      const text = value.replaceAll(/&(?!lt;|gt;)#?\w+;/g, (entity) =>
        parseEntities(entity, { nonTerminated: false }),
      );
      if (capitalize && (field === "title" || field === "container-title")) {
        prepared[field] = capitalizeTitle(
          titleParts(text, field === "title" ? item["title-short"] : undefined),
          field === "container-title",
          { locale, language: language ?? locale },
        );
      } else {
        prepared[field] = text;
      }
    }
    return prepared;
  });
}
