import { readFileSync, writeFileSync } from "node:fs";

// The typed keys of the probe: searches made from the words of random papers of the corpus, typed letter by letter.
// Usage: node make-keys.mjs <corpus.jsonl> <papers> <searches per kind> <seed> <out.json>
import { args, print } from "./script.ts";

const [CORPUS, PAPERS, EACH, SEED, OUT] = args(
  "<corpus> <papers> <searches> <seed> <out>",
);
let state = Number(SEED) >>> 0;
const next = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const papers = readFileSync(CORPUS, "utf8")
  .split("\n")
  .slice(0, Number(PAPERS))
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const LATIN = /^\p{Script=Latin}+$/u;
const STOP = new Set(
  "the and for with from into that this their its are was were not but how why what use using between among under over via can".split(
    " ",
  ),
);
const words = (title) =>
  title
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) =>
        LATIN.test(word) && word.length >= 4 && !STOP.has(word.toLowerCase()),
    );
const usable = papers.filter(
  (paper) =>
    words(paper.title).length >= 4 &&
    paper.authors[0] &&
    /\p{Script=Latin}/u.test(paper.authors[0]),
);
const pick = (list) => list[Math.floor(next() * list.length)];
const KINDS = {
  "one title word": (paper) => pick(words(paper.title)).toLowerCase(),
  "two title words": (paper) => {
    const all = words(paper.title);
    const at = Math.floor(next() * (all.length - 1));
    return all
      .slice(at, at + 2)
      .join(" ")
      .toLowerCase();
  },
  "three title words": (paper) => {
    const all = words(paper.title);
    const at = Math.floor(next() * (all.length - 2));
    return all
      .slice(at, at + 3)
      .join(" ")
      .toLowerCase();
  },
  "first words of a title": (paper) =>
    paper.title
      .split(/\s+/u)
      .slice(0, 4)
      .join(" ")
      .replaceAll(/["():]/gu, ""),
  "author and title word": (paper) =>
    `${paper.authors[0].split(/\s+/u).at(-1)} ${pick(words(paper.title)).toLowerCase()}`,
  "two abstract words": (paper) => {
    const all = words(paper.abstract);
    return all.length < 2 ? "" : `${pick(all)} ${pick(all)}`.toLowerCase();
  },
};
const keys = [];
const searches = [];
for (const [kind, make] of Object.entries(KINDS))
  for (let i = 0; i < Number(EACH);) {
    const text = make(pick(usable)).trim();
    if (text.length < 4) continue;
    i++;
    searches.push({ kind, text });
    for (let end = 1; end <= text.length; end++) {
      const typed = text.slice(0, end);
      if (!typed.endsWith(" ")) keys.push({ kind, text: typed });
    }
  }
writeFileSync(OUT, JSON.stringify(keys));
writeFileSync(
  OUT.replace(".json", ".searches.json"),
  JSON.stringify(searches, null, 1),
);
print(searches.length, "searches", keys.length, "keys");
