import { decodeHTMLStrict } from "entities/decode";

import type { CslItemData } from "@zotlit/db";

import { styleFileOf } from "./csl-style.ts";

const SUBTITLE_STYLE =
  /(?:^|\/)(?:(?:apa|academy-of-management)(?:$|-)|freshwater-science)/;

export function prepareItems(
  items: readonly CslItemData[],
  styleXml: string | undefined,
): CslItemData[] {
  const style = styleXml === undefined ? undefined : styleFileOf("", styleXml);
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
        decodeHTMLStrict(entity),
      );
      if (capitalize && (field === "title" || field === "container-title")) {
        prepared[field] = text.replaceAll(/[:?!] \p{Ll}/gu, (part) =>
          part.toUpperCase(),
        );
      } else {
        prepared[field] = text;
      }
    }
    return prepared;
  });
}
