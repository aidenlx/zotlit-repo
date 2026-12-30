import { load } from "./load.mjs";
const { MARKDOWN_READER: READER } = load("#worker/reader.ts");
import { groupsOf } from "./ast.mjs";
import { openPandoc } from "./pandoc.mjs";
let convert,
  runs = 0;
export async function pandoc(options, stdin, extra) {
  // The memory of one instance only grows, so a new one starts after many documents.
  if (!convert || runs++ % 4000 === 3999) convert = await openPandoc();
  return convert(options, stdin, extra);
}

async function cached(_name, keys, make) {
  const map = new Map();
  const todo = [...new Set(keys)];
  for (let i = 0; i < todo.length; i += 500) {
    const part = todo.slice(i, i + 500);
    const made = await make(part);
    part.forEach((k, j) => map.set(k, made[j]));
  }
  return keys.map((k) => map.get(k));
}
const read = async (reader, text) => {
  const { stdout, stderr } = await pandoc({ from: reader, to: "json" }, text);
  if (!stdout) throw new Error(stderr);
  return { groups: groupsOf(JSON.parse(stdout)) };
};

// Pandoc gives no source positions. Each key gets one letter that names its offset, in a run beside the first one: a letter for a
// letter, so no width changes. The run counts only when its groups equal those of the first run.
const LETTERS = [...range(0x1401, 0x166c), ...range(0x12000, 0x12399)];
function* range(a, b) {
  for (let c = a; c <= b; c++) yield String.fromCodePoint(c);
}
const KEY = /(?<![\p{L}\p{N}])@\{?([\p{L}\p{N}_])/gu;

function mark(text) {
  const at = [];
  // A label of an example list and its references stay as they are: they must stay equal.
  const labels = new Set(
    [...text.matchAll(/^[ \t>*+\-\d.:~]*\(?\d*@([\p{L}\p{N}_-]+)[.)]/gmu)].map(
      (m) => m[1],
    ),
  );
  const marked = text.replaceAll(KEY, (m, c, offset) => {
    if (
      at.length === LETTERS.length ||
      (labels.size > 0 &&
        labels.has(
          /^@\{?([\p{L}\p{N}_-]*)/u.exec(text.slice(offset, offset + 80))[1],
        ))
    )
      return m;
    at.push([offset, c]);
    return m.slice(0, m.length - c.length) + LETTERS[at.length - 1];
  });
  const index = new Map(at.map((x, i) => [LETTERS[i], x]));
  return { marked, index };
}

async function truthOf(reader, text) {
  const plain = await read(reader, text);
  if (plain.error || plain.groups.length === 0) return plain;
  const { marked, index } = mark(text);
  const second = await read(reader, marked);
  const restore = (s) =>
    s.replaceAll(/[ᐁ-ᙿ\u{12000}-\u{123ff}]/gu, (c) => index.get(c)?.[1] ?? c);
  const same =
    restore(JSON.stringify(second.groups)) === JSON.stringify(plain.groups);
  const groups = plain.groups.map((g, i) => ({
    ...g,
    items: g.items.map((item, j) => ({
      ...item,
      at: same
        ? (index.get([...second.groups[i].items[j].id][0])?.[0] ?? null)
        : null,
    })),
  }));
  return { groups, placed: same };
}

/** For each text: `{ groups, placed }` or `{ error }`. `items[].at` is the offset of the `@` of the key. */
export async function truth(texts, reader = READER) {
  const all = await cached(reader, texts, async (part) => {
    const out = [];
    for (const t of part) out.push(await truthOf(reader, t));
    return out;
  });
  return all.map((t) =>
    t.error ? t : { ...t, groups: distinct(t.groups, t.placed) },
  );
}

// A note that is referenced twice, and a figure whose caption is also its alt text, repeat their groups.
function distinct(groups, placed) {
  const seen = new Set();
  return groups.filter((g) => {
    // When no group of the text could be placed, one with the same text and parts counts as the same one.
    const at =
      g.items[0].at ??
      (placed === false ? JSON.stringify([g.raw, g.items]) : null);
    if (at === null) return true;
    if (seen.has(at)) return false;
    return seen.add(at);
  });
}

// A citation inside a suffix counts as its text for the locator, so it goes in as a plain span.
const bare = (x) =>
  Array.isArray(x)
    ? x.map(bare)
    : x && typeof x === "object"
      ? x.t === "Cite"
        ? { t: "Span", c: [["", [], []], bare(x.c[1])] }
        : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, bare(v)]))
      : x;

const LABELS = [
  "book",
  "chapter",
  "column",
  "figure",
  "folio",
  "issue",
  "line",
  "note",
  "opus",
  "page",
  "number-of-pages",
  "paragraph",
  "part",
  "section",
  "sub-verbo",
  "verse",
  "volume",
];
const STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" default-locale="en-US"><info><title>probe</title><id>probe</id></info>
<citation><layout delimiter="⟪next⟫"><text value="⟪item⟫"/><choose>${LABELS.map((l, i) => `<${i > 0 ? "else-if" : "if"} locator="${l}"><text value="${l}"/></${i > 0 ? "else-if" : "if"}>`).join("")}</choose><text value="⟪loc⟫"/><text variable="locator"/><text value="⟪rest⟫"/></layout></citation></style>`;

/** The locator that Pandoc's citeproc reads from each suffix (a list of inlines): `{ label, value, rest }`, or null without one. */
export async function locators(suffixes) {
  const keys = suffixes.map((s) => JSON.stringify(s));
  return cached("locators", keys, async (part) => {
    const cite = (s) => ({
      t: "Para",
      c: [
        {
          t: "Cite",
          c: [
            [
              {
                citationId: "x",
                citationPrefix: [],
                citationSuffix: bare(JSON.parse(s)),
                citationMode: { t: "NormalCitation" },
                citationNoteNum: 0,
                citationHash: 0,
              },
            ],
            [{ t: "Str", c: "x" }],
          ],
        },
      ],
    });
    const doc = {
      "pandoc-api-version": [1, 24],
      meta: {},
      blocks: part.map(cite),
    };
    const { stdout, stderr } = await pandoc(
      {
        from: "json",
        to: "json",
        citeproc: true,
        csl: "probe.csl",
        bibliography: ["b.json"],
        metadata: { "suppress-bibliography": true },
      },
      JSON.stringify(doc),
      {
        "probe.csl": STYLE,
        "b.json": JSON.stringify([{ id: "x", type: "book", title: "x" }]),
      },
    );
    if (!stdout) throw new Error(stderr);
    const { blocks } = JSON.parse(stdout);
    const { canon } = await import("./ast.mjs");
    return part.map((_, i) => {
      const text = canon(blocks[i].c[0].c[1], true);
      const m = /⟪item⟫(.*?)⟪loc⟫(.*?)⟪rest⟫(.*)$/su.exec(text);
      if (!m) throw new Error(`no locator in ${text}`);
      return m[1] === "" && m[2] === ""
        ? null
        : { label: m[1], value: m[2], rest: m[3] };
    });
  });
}
