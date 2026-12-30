import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

import { scanCitations } from "./citation-reader/groups.ts";
import { readerOptions } from "./reader-options.ts";

function pure(source: string) {
  return (
    !/obsidian|zotlit|%%/i.test(source) &&
    !/(?:from|import)\s*\(?\s*["'](?!\.\/|entities\/decode["'])/.test(source)
  );
}
it("keeps host syntax and dependencies outside the reader", () => {
  const dir = new URL("./citation-reader/", import.meta.url);
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" }))
    expect(pure(readFileSync(new URL(name, dir), "utf8")), name).toBe(true);
  expect(pure('import "../hide.ts"')).toBe(false);
  expect(pure('text.includes("%%")')).toBe(false);
});
it.each(["[", "![", "[@K "])("resumes after deeply nested %s", (open) => {
  for (const close of ["", "]"])
    expect(
      scanCitations(
        `${open.repeat(320)}a${close.repeat(320)}\n\n[@after]`,
        readerOptions,
      ).at(-1)?.items[0]?.id,
    ).toBe("after");
});
