import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { Pandoc } from "./ast.ts";
import { loadCiteproc } from "./citeproc.ts";

import { CITEPROC_PATH } from "#__fixtures__/citation-engine.ts";
import { oracleTexts, readOracle } from "#__fixtures__/oracle/cases.ts";
import { citationBlock } from "#core/pandoc/citations.ts";
import { blocks as pandocBlocks } from "#worker/citation-index/pandoc.ts";
import { readBlocks } from "#worker/citation-reader/groups.ts";
import { readerOptions } from "#worker/reader.ts";

const oracle = readOracle();
const citeproc = await loadCiteproc(
  new Blob([await readFile(CITEPROC_PATH)]).stream(),
);

describe("the citation module beside the ZotLit build of Pandoc 3.15", () => {
  it.each(oracle.cases)("answers $name with the same blocks", (oracleCase) => {
    const { items, style, locale } = oracleTexts(oracle, oracleCase);
    const input =
      oracleCase.citations === undefined
        ? undefined
        : pandocBlocks(
            readBlocks(oracleCase.citations.join("\n\n"), readerOptions),
          ).map((block) => {
            if (
              block.t !== "Para" ||
              block.c.length !== 1 ||
              block.c[0]?.t !== "Cite"
            )
              return block;
            return citationBlock(...block.c[0].c);
          });
    expect(input).toEqual(oracleCase.input);
    const answer =
      input === undefined
        ? citeproc.bibliography(items, style, locale)
        : citeproc.citations({
            blocksJson: JSON.stringify(input),
            items,
            style,
            locale,
            bibliography: "entries",
          });
    const blocks =
      answer.kind === "answer"
        ? (JSON.parse(answer.json) as Pandoc).blocks
        : null;
    expect(blocks).toEqual(oracleCase.blocks);
  });
});
