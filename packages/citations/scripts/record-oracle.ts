#!/usr/bin/env node
import type { OracleCase } from "#__fixtures__/oracle/cases.ts";
import type { Pandoc } from "#worker/citation-engine/ast.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

import { pandocRelease } from "@zotlit/pandoc-pack/pandoc-release.ts";
import type { VirtualFiles } from "@zotlit/pandoc-pack/worker/protocol.ts";
import { createPandocRuntime } from "@zotlit/pandoc-pack/worker/runtime.ts";

import {
  ORACLE_PATH,
  oracleTexts,
  readOracle,
} from "#__fixtures__/oracle/cases.ts";
import { MARKDOWN_READER } from "#worker/reader.ts";

const oracle = readOracle();
const pandoc = await createPandocRuntime(
  new Uint8Array(readFileSync(join(await pandocRelease(), "pandoc.wasm"))),
  (line) => process.stderr.write(`${line}\n`),
);

function officialBlocks(oracleCase: OracleCase): OracleCase["blocks"] {
  const { markdown, items, style, locale } = oracleTexts(oracle, oracleCase);
  const lang = locale === undefined ? {} : { lang: locale };
  const files: VirtualFiles = {
    "bibliography.json": items,
    ...(style !== undefined && { "style.csl": style }),
  };
  const { stdout, stderr } = pandoc.convert({
    options: {
      to: "json",
      standalone: false,
      filters: ["citeproc"],
      ...(style !== undefined && { csl: "style.csl" }),
      ...(markdown === undefined
        ? { from: "csljson", metadata: lang }
        : {
            from: MARKDOWN_READER,
            bibliography: ["bibliography.json"],
            metadata: { "suppress-bibliography": true, ...lang },
          }),
    },
    stdin: markdown ?? items,
    files,
  });
  return stderr ? null : (JSON.parse(stdout) as Pandoc).blocks;
}

const recorded = oracle.cases.map((oracleCase) => ({
  ...oracleCase,
  ...(oracleCase.citations === undefined
    ? {}
    : {
        input: (
          JSON.parse(
            pandoc.convert({
              options: { from: MARKDOWN_READER, to: "json" },
              stdin: oracleCase.citations.join("\n\n"),
              files: {},
            }).stdout,
          ) as Pandoc
        ).blocks,
      }),
  blocks: officialBlocks(oracleCase),
}));
const text = JSON.stringify({ ...oracle, cases: recorded });
writeFileSync(
  ORACLE_PATH,
  brotliCompressSync(text, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
      [constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(text),
    },
  }),
);
const changed = recorded.filter(
  ({ blocks }, place) =>
    JSON.stringify(blocks) !== JSON.stringify(oracle.cases[place]!.blocks),
);
process.stdout.write(
  [
    `Recorded ${recorded.length} cases. The answers of ${changed.length} changed.`,
    ...changed.map(({ name }) => name),
    "",
  ].join("\n"),
);
