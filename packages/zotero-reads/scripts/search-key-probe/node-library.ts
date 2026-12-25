import { DatabaseSync } from "node:sqlite";

import { connectClient } from "@zotlit/db/client/node";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";

export function openLibrary(path: string) {
  const sqlite = new DatabaseSync(path, {
    allowExtension: true,
    readOnly: true,
  });
  loadSearchTokenizer(sqlite, hostLibrary()!);
  sqlite.exec("pragma cache_size = -4096; pragma temp_store = file");
  return { sqlite, db: connectClient(sqlite) };
}

export function randomOf(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LATIN = /^[A-Za-z]+$/u;
export const STOP = new Set(
  "the and for with from into that this their its are was were not but how why what use using between among under over via can does than then have has our some more most both each such only also new one two three case study studies based".split(
    " ",
  ),
);
export const wordsOf = (text: string) =>
  text.split(/[^\p{L}\p{N}]+/u).filter((word) => LATIN.test(word));
export const share = (part: number, all: number) =>
  `${part}/${all} (${((100 * part) / Math.max(1, all)).toFixed(0)}%)`;
