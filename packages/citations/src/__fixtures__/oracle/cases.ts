import type { Block } from "#worker/citation-engine/ast.ts";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

import type { CslItemData } from "@zotlit/db";

import { withDefaultLocale } from "#core/pandoc/csl-style.ts";

export interface Oracle {
  readonly styles: Readonly<Record<string, string>>;
  readonly items: readonly CslItemData[];
  readonly cases: readonly OracleCase[];
}

export interface OracleCase {
  readonly name: string;
  readonly items: readonly number[];
  readonly input?: readonly Block[];
  readonly citations?: readonly string[];
  readonly style?: string;
  readonly styleLocale?: string;
  readonly locale?: string;
  readonly blocks: readonly Block[] | null;
}

export const ORACLE_PATH = new URL("pandoc-3.15.json.br", import.meta.url);

export const readOracle = () =>
  JSON.parse(
    brotliDecompressSync(readFileSync(ORACLE_PATH)).toString("utf8"),
  ) as Oracle;

export function oracleTexts(
  { items, styles }: Oracle,
  { items: places, citations, style, styleLocale, locale }: OracleCase,
) {
  return {
    markdown: citations?.join("\n\n"),
    items: JSON.stringify(places.map((place) => items[place])),
    style:
      style === undefined
        ? undefined
        : withDefaultLocale(styles[style]!, styleLocale),
    locale,
  };
}
