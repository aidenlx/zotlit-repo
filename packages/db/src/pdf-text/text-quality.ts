import type { PageFacts } from "#pdf-record/index.ts";

import type { PageQualityStatus } from "@zotlit/shared/anchor";
import { isGarbled, pageQuality } from "@zotlit/shared/page-quality";

import type { PageLines } from "./page-text.ts";

/** A garbled running head does not count: neither a reader nor the search gets its text. */
export function textQuality(
  page: PageFacts,
  { furniture }: Pick<PageLines, "furniture">,
): PageQualityStatus {
  if (page.status === "failed") return pageQuality(null);
  const quality = pageQuality(page.quality);
  const body = page.lines.filter((_, place) => !furniture.includes(place));
  return quality === "read" && isGarbled(body.map(({ text }) => text))
    ? "broken-cmap"
    : quality;
}
