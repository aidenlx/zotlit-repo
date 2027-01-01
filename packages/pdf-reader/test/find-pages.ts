import type { Hits } from "#/core/find/hits.ts";
import type { PageText } from "#/core/find/page-text.ts";

import { hitsOf } from "#/core/find/hits.ts";
import { pageTextOf } from "#/core/find/page-text.ts";

export const pageOf = (...lines: readonly string[]): PageText =>
  pageTextOf({
    items: lines.map((str, index) => ({
      str,
      transform: [10, 0, 0, 10, 72, 700 - 20 * index],
      width: 400,
      height: 10,
      dir: "ltr",
      fontName: "f1",
      hasEOL: index < lines.length - 1,
    })),
    view: [0, 0, 612, 792],
    rotate: 0,
  });

export function hitsOfWord(pages: readonly PageText[], word: string): Hits {
  return hitsOf(
    pages.map(({ text }, pageIndex) => {
      const counted = text.replaceAll("\n", "");
      const starts: number[] = [];
      for (
        let at = counted.indexOf(word);
        at !== -1;
        at = counted.indexOf(word, at + 1)
      )
        starts.push(at);
      return {
        starts,
        hit: (matchIndex) => ({
          match: { pageIndex, matchIndex },
          spans: [
            { pageIndex, start: starts[matchIndex]!, length: word.length },
          ],
        }),
      };
    }),
  );
}
