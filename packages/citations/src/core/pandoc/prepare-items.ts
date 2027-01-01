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

function capitalizeFirst(part: string, locale: string): string {
  for (const match of part.matchAll(FIRST_WORD)) {
    const word = match[0];
    if (word.length > 1 && word.startsWith("<")) continue;
    if (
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
  locale: string,
): string {
  const singleSubtitle =
    !container && parts.length === 3 && parts[0] !== "" && parts[2] !== "";
  const space = locale.toLowerCase() === "fr" ? "\u202f" : "";
  return parts
    .map((part, index) => {
      if (index % 2 === 0) {
        return index === 0 && singleSubtitle
          ? part
          : capitalizeFirst(part, locale);
      }
      if (/[-—]/.test(part)) return "—";
      if (singleSubtitle && part.includes(":")) return `${space}: `;
      const mark = /[:?!] /.exec(part);
      return mark ? space + mark[0] : part;
    })
    .join("");
}

export function prepareItems(
  items: readonly CslItemData[],
  styleXml: string | undefined,
): CslItemData[] {
  const style = styleXml === undefined ? undefined : styleFileOf("", styleXml);
  const language =
    /^[a-z]{2,3}(?=-|$)/i.exec(style?.defaultLocale ?? "")?.[0] ?? "en";
  const capitalize = style !== undefined && SUBTITLE_STYLE.test(style.id);
  return items.map((item) => {
    const prepared = { ...item };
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
          language,
        );
      } else {
        prepared[field] = text;
      }
    }
    return prepared;
  });
}
