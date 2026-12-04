import type { SyntheticPaper } from "@zotlit/zotero-reads/__fixtures__/synthetic-library.ts";

import type { PassQuery } from "../__fixtures__/search-pass/pass.ts";

const swapped = (word: string) =>
  word.length < 4
    ? word
    : `${word.slice(0, 1)}${word.slice(2, 3)}${word.slice(1, 2)}${word.slice(3)}`;

export function phoneQueries(
  papers: readonly SyntheticPaper[],
  count = 300,
): PassQuery[] {
  const step = Math.max(1, Math.floor(papers.length / count));
  const queries = papers
    .filter((_, index) => index % step === 0)
    .slice(0, count)
    .flatMap((paper): PassQuery[] => {
      const surname = paper.creators[0]?.[1];
      const cjk = paper.language !== "en";
      return [
        ...(cjk
          ? [
              { q: paper.title.slice(3, 4), class: "cjk-1" },
              { q: paper.title.slice(3, 5), class: "cjk-2" },
              { q: paper.title.slice(2, 8), class: "cjk-6" },
            ]
          : [
              { q: paper.title.slice(0, 1), class: "typing-1" },
              { q: paper.title.slice(0, 2), class: "typing-2" },
              { q: paper.title.slice(0, 4), class: "typing-4" },
              {
                q: paper.title.split(" ").slice(0, 2).join(" "),
                class: "title-words",
              },
            ]),
        ...(surname
          ? [
              { q: surname, class: "name" },
              { q: `${surname} ${paper.year}`, class: "name-year" },
              { q: swapped(surname.toLowerCase()), class: "slip" },
            ]
          : []),
        { q: paper.citationKey, class: "citation-key" },
      ];
    });
  return [
    ...new Map(
      [...queries, { q: "xy", class: "rare-2" }].map((query) => [
        query.q,
        query,
      ]),
    ).values(),
  ];
}
