import { readFile, writeFile } from "node:fs/promises";

import { dynamicRegExp } from "@zotlit/config/regex";

// regexpp validates the aliases but does not export its lists.
const parser = await readFile(
  new URL(import.meta.resolve("@eslint-community/regexpp")),
  "utf8",
);
function names(table) {
  const line = parser
    .split("\n")
    .find((line) => line.startsWith(`const ${table} = new DataSet(`));
  if (!line) throw new Error(`Cannot find ${table} in regexpp`);
  return JSON.parse(`[${line.slice(line.indexOf("(") + 1, -2)}]`)
    .join(" ")
    .split(" ")
    .filter(Boolean);
}

const blocks = [];
// Keep high and low surrogates apart so that each represents itself.
for (const [low, high] of [
  [0, 0xdbff],
  [0xdc00, 0xffff],
  [0x10000, 0x10ffff],
]) {
  let text = "";
  for (let start = low; start <= high; start += 4096)
    text += String.fromCodePoint(
      ...Array.from(
        { length: Math.min(4096, high - start + 1) },
        (_, i) => start + i,
      ),
    );
  blocks.push({ low, text, width: low > 0xffff ? 2 : 1 });
}

const sets = [];
const aliases = {};
const indexes = new Map();
function property(key, escape) {
  const runs = dynamicRegExp(
    "Unicode property accepted by regexpp",
    `${escape}+`,
    "gu",
  );
  const bounds = [];
  for (const { low, text, width } of blocks) {
    for (const match of text.matchAll(runs)) {
      const start = low + match.index / width;
      if (bounds.at(-1) === start - 1) bounds.pop();
      else bounds.push(start);
      bounds.push(start + match[0].length / width - 1);
    }
  }
  const id = bounds.join(",");
  if (!indexes.has(id)) indexes.set(id, sets.push(bounds) - 1);
  aliases[key] = indexes.get(id);
}
property("\\s", "\\s");
for (const key of [...names("gcValueSets"), ...names("binPropertySets")])
  property(key, `\\p{${key}}`);
for (const value of names("scValueSets"))
  for (const script of ["sc", "scx"]) {
    if (value === "Hrkt" || value === "Katakana_Or_Hiragana") continue;
    const key = `${script}=${value}`;
    property(key, `\\p{${key}}`);
  }

function hostEscape(codePoint, unicode) {
  const hex = codePoint.toString(16);
  return unicode ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

function foldClasses(unicode) {
  const candidates = [];
  for (
    let codePoint = 0;
    codePoint <= (unicode ? 0x10ffff : 0xffff);
    codePoint++
  ) {
    const text = String.fromCodePoint(codePoint);
    if (text.toLowerCase() !== text || text.toUpperCase() !== text)
      candidates.push(codePoint);
  }
  const haystack = String.fromCodePoint(...candidates);
  const seen = new Set();
  const classes = [];
  for (const codePoint of candidates) {
    if (seen.has(codePoint)) continue;
    const one = dynamicRegExp(
      "one character, to read its case folding class from the host's RegExp",
      `[${hostEscape(codePoint, unicode)}]`,
      unicode ? "giu" : "gi",
    );
    const members = Array.from(
      haystack.matchAll(one),
      ([match]) => match.codePointAt(0) ?? 0,
    );
    for (const member of members) seen.add(member);
    if (members.length > 1) classes.push(members);
  }

  return classes;
}

// Each list is written as its first number and the steps to the next, and
// each number as 5-bit digits, low first, with the sixth bit on each digit
// before the last: linear-regexp.ts reads them back at its first use.
const DIGITS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function digits(number) {
  let text = "";
  for (let rest = number; ;) {
    const digit = rest & 31;
    rest = Math.floor(rest / 32);
    text += DIGITS[rest > 0 ? digit | 32 : digit];
    if (rest === 0) return text;
  }
}
function stepLists(lists) {
  return lists
    .map((list) =>
      [list.length, ...list.map((n, i) => n - (list[i - 1] ?? 0))]
        .map(digits)
        .join(""),
    )
    .join("");
}
const ascending = (classes) =>
  classes.map((members) => members.toSorted((a, b) => a - b));

const data = {
  unicode: process.versions.unicode,
  aliases,
  sets: stepLists(sets),
  legacyFold: stepLists(ascending(foldClasses(false))),
  unicodeFold: stepLists(ascending(foldClasses(true))),
};
await writeFile(
  new URL("../src/regexp-unicode.json", import.meta.url),
  `${JSON.stringify(data)}\n`,
);
