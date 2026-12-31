import { readFile, writeFile } from "node:fs/promises";
import propertyAliases from "unicode-property-aliases-ecmascript";
import valueAliases from "unicode-property-value-aliases-ecmascript";

const UNICODE_VERSION = "17.0.0";
async function ucd(path) {
  return (await import(`@unicode/unicode-${UNICODE_VERSION}/${path}.mjs`))
    .default;
}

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

const sets = [];
const aliases = {};
const indexes = new Map();
function property(key, ranges) {
  const bounds = [];
  for (const { begin, end } of ranges) {
    if (bounds.at(-1) === begin - 1) bounds.pop();
    else bounds.push(begin);
    bounds.push(end - 1);
  }
  const id = bounds.join(",");
  if (!indexes.has(id)) indexes.set(id, sets.push(bounds) - 1);
  aliases[key] = indexes.get(id);
}

// WhiteSpace and LineTerminator of ECMAScript.
property(
  "\\s",
  [
    { begin: 0x9, end: 0xe },
    { begin: 0x2028, end: 0x202a },
    { begin: 0xfeff, end: 0xff00 },
    ...(await ucd("General_Category/Space_Separator/ranges")),
  ].toSorted((a, b) => a.begin - b.begin),
);
const categories = valueAliases.get("General_Category");
for (const key of names("gcValueSets"))
  property(
    key,
    await ucd(`General_Category/${categories.get(key) ?? key}/ranges`),
  );
for (const key of names("binPropertySets"))
  property(
    key,
    await ucd(`Binary_Property/${propertyAliases.get(key) ?? key}/ranges`),
  );
const scripts = valueAliases.get("Script");
for (const value of names("scValueSets")) {
  if (value === "Hrkt" || value === "Katakana_Or_Hiragana") continue;
  const script = scripts.get(value) ?? value;
  property(`sc=${value}`, await ucd(`Script/${script}/ranges`));
  property(`scx=${value}`, await ucd(`Script_Extensions/${script}/ranges`));
}

function foldClasses(last, canonicalize) {
  const classes = Map.groupBy(
    Array.from({ length: last + 1 }, (_, codePoint) => codePoint),
    canonicalize,
  );
  return [...classes.values()]
    .filter(({ length }) => length > 1)
    .toSorted(([a], [b]) => a - b);
}

// Canonicalize of ECMAScript, without and with the u flag.
const upper = await ucd("Simple_Case_Mapping/Uppercase/code-points");
const specialUpper = await ucd("Special_Casing/Uppercase/code-points");
const legacyFold = foldClasses(0xffff, (unit) => {
  if (specialUpper.has(unit)) return unit;
  const mapped = upper.get(unit) ?? unit;
  return mapped > 0xffff || (unit >= 128 && mapped < 128) ? unit : mapped;
});
const commonFold = await ucd("Case_Folding/C/code-points");
const simpleFold = await ucd("Case_Folding/S/code-points");
const unicodeFold = foldClasses(
  0x10ffff,
  (codePoint) =>
    commonFold.get(codePoint) ?? simpleFold.get(codePoint) ?? codePoint,
);

// stepLists in ../src/linear-regexp.ts reads this encoding and documents it.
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

const data = {
  unicode: UNICODE_VERSION.replace(/\.0$/, ""),
  aliases,
  sets: stepLists(sets),
  legacyFold: stepLists(legacyFold),
  unicodeFold: stepLists(unicodeFold),
};
await writeFile(
  new URL("../src/regexp-unicode.json", import.meta.url),
  `${JSON.stringify(data)}\n`,
);
