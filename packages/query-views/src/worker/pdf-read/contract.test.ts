import { expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import { success } from "./contract.ts";

const NEXT = regex("pdf-pages=(?<from>\\d+)(?:-(?<to>\\d+))?$", "u");

const page = (pdfPage: number) => ({
  pdfPage,
  pageLabel: null,
  text: "é\n".repeat(200),
});

const answer = (first: number, end: number, maxBytes: number) => {
  const text = success(
    {
      attachment: { indexedKey: "PDF2LIVE", file: "book.pdf" },
      pageCount: 40,
      range: { first, end },
      pages: Array.from({ length: end - first }, (_, at) =>
        page(first + at + 1),
      ),
    },
    maxBytes,
  );
  return {
    bytes: new TextEncoder().encode(text).length,
    ...(JSON.parse(text) as {
      truncated: boolean;
      continue: string | null;
      pages: { pdfPage: number }[];
    }),
  };
};

it("gives each page of a range once when an agent follows continue", () => {
  const read: number[] = [];
  let range: [number, number] | null = [2, 38];
  while (range !== null) {
    const { bytes, truncated, pages, ...rest } = answer(...range, 5000);
    expect(bytes).toBeLessThanOrEqual(5000);
    read.push(...pages.map(({ pdfPage }) => pdfPage));
    const next = NEXT.exec(rest.continue ?? "")?.groups;
    range = truncated
      ? [Number(next?.from) - 1, Number(next?.to ?? next?.from)]
      : null;
  }
  expect(read).toEqual(Array.from({ length: 36 }, (_, at) => at + 3));
});

it("has nothing to read after the last page", () => {
  expect(answer(35, 40, 50_000)).toMatchObject({
    truncated: false,
    continue: null,
  });
});
