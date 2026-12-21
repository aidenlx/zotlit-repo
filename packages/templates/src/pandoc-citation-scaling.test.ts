import { expect, it } from "vitest";

import { scanPandocCitations } from "./pandoc-citation.ts";

it.each([1_000, 2_000, 4_000, 8_000])(
  "finds %i citations among code, footnotes and links",
  (count) => {
    const source =
      "[@normal] @author [p. 3; -@other] `@code` [^@note] [@link](url)\n".repeat(
        count / 2,
      );
    expect(scanPandocCitations(source)).toHaveLength(count);
  },
);
