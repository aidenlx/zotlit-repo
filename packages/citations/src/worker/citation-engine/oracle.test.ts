import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { Pandoc } from "./ast.ts";
import { loadCiteproc } from "./citeproc.ts";

import { CITEPROC_PATH } from "#__fixtures__/citation-engine.ts";
import { oracleTexts, readOracle } from "#__fixtures__/oracle/cases.ts";

const oracle = readOracle();
const citeproc = await loadCiteproc(
  new Blob([await readFile(CITEPROC_PATH)]).stream(),
);

describe("the citation module beside the official Pandoc 3.15", () => {
  it.each(oracle.cases)("answers $name with the same blocks", (oracleCase) => {
    const { items, style, locale } = oracleTexts(oracle, oracleCase);
    const answer =
      oracleCase.input === undefined
        ? citeproc.bibliography(items, style, locale)
        : citeproc.citations(
            JSON.stringify(oracleCase.input),
            items,
            style,
            locale,
          );
    const blocks =
      answer.kind === "answer"
        ? (JSON.parse(answer.json) as Pandoc).blocks
        : null;
    expect(blocks).toEqual(oracleCase.blocks);
  });
});
