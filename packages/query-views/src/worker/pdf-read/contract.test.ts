import { expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { parseAnchorSubpath } from "@zotlit/shared/anchor-link";

import { passageLink, success } from "./contract.ts";

const NEXT = regex(" [a-z-]+=(?<from>\\d+)(?:-(?<to>\\d+))?(?:,unread)?$", "u");

const ROWS = {
  pages: (place: number) => ({
    pdfPage: place,
    pageLabel: null,
    quality: "read" as const,
    blocks: Array.from({ length: 8 }, () => ({
      text: "é\n".repeat(20),
      link: `#page=${place}`,
    })),
  }),
  outline: (place: number) => ({
    level: 1,
    title: "é".repeat(300),
    pdfPage: place,
    pageLabel: null,
  }),
};

const answer = (
  name: "pages" | "outline",
  [first, end]: readonly [number, number],
  maxBytes: number,
) => {
  const text = success(
    { pageCount: 40 },
    {
      key: "PDF2LIVE",
      name,
      range: { first, end },
      count: 40,
      rows: Array.from({ length: end - first }, (_, at) =>
        ROWS[name](first + at + 1),
      ),
    },
    maxBytes,
  );
  return {
    bytes: new TextEncoder().encode(text).length,
    ...(JSON.parse(text) as {
      truncated: boolean;
      continue: string | null;
      pages?: { pdfPage: number }[];
      outline?: { pdfPage: number }[];
    }),
  };
};

it.for(["pages", "outline"] as const)(
  "gives each row of the %s once when an agent follows continue",
  (name) => {
    const read: number[] = [];
    let range: [number, number] | null = [2, 38];
    while (range !== null) {
      const { bytes, truncated, ...rest } = answer(name, range, 5000);
      expect(bytes).toBeLessThanOrEqual(5000);
      read.push(...rest[name]!.map(({ pdfPage }) => pdfPage));
      const next = NEXT.exec(rest.continue ?? "")?.groups;
      range = truncated
        ? [Number(next?.from) - 1, Number(next?.to ?? next?.from)]
        : null;
    }
    expect(read).toEqual(Array.from({ length: 36 }, (_, at) => at + 3));
  },
);

it.for([
  [[35, 40], null],
  [[30, 36], "key=PDF2LIVE pdf-pages=37-40,unread"],
  [[0, 5], "key=PDF2LIVE pdf-pages=6-10,unread"],
] as const)("after the pages %j, goes on with %s", ([range, next]) => {
  expect(answer("pages", range, 50_000)).toMatchObject({
    truncated: false,
    continue: next,
  });
});

it("writes the characters of a passage as they are, and the Reader reads them back", () => {
  const anchor: DurableAnchor<PdfLocator> = {
    exact: "注意力 (n = 40) & 50% [2] é 𠮷",
    prefix: "",
    suffix: "",
    hint: { kind: "pdf", pageIndex: 3, at: 0.25 },
  };
  const link = passageLink(anchor);
  expect(link).toContain("注意力");
  expect(link).not.toMatch(/[\s()[\]]/u);
  expect(parseAnchorSubpath(link)).toEqual(anchor);
  expect(parseAnchorSubpath(new URL(`file:///a.pdf${link}`).hash)).toEqual(
    anchor,
  );
});
