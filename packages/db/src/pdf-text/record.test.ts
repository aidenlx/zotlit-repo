import { expect, it } from "vitest";

import { decodePages, encodePdfText, partOfPage } from "./record.ts";

import { printedPage } from "#__fixtures__/pdf-page.ts";

it("gives the pages back from the parts of a record, and tells the part of a page", () => {
  const pages = Array.from({ length: 40 }, (_, page) =>
    page === 3
      ? printedPage([])
      : printedPage([`Page ${page}`, "", "注意 “text”"], {
          detected: String(page),
        }),
  );

  const parts = encodePdfText({ source: "text-layer", pages });

  expect(decodePages(parts)).toEqual(pages);
  const { part, at } = partOfPage(35);
  expect(decodePages([parts[part]!])[at]).toEqual(pages[35]);
});
